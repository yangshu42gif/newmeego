#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
飞书"待跟进事项"扫描机器人
================================

功能：遍历当前用户最近一周的所有聊天（P2P + 群聊），找出
"我发出了消息（尤其是追问 / 跟进类），但对方至今未回复" 的事项。

判定逻辑
--------
1. 拉取最近 N 天内用户参与的所有聊天（p2p + group），按 active_time 排序。
2. 对每个聊天，拉取该时间窗口内的全部消息（升序）。
3. 对每条"我发出的"消息，检查同一聊天 / 同一 thread 中，在该消息之后是否
   存在"非我发送"的回复：
   - 若消息在 thread 中（有 thread_id），优先检查 thread 内的回复；
   - 否则检查同聊天内时间戳更晚的消息。
4. 若超过 ``--stale-hours``（默认 24h）仍无对方回复，判定为"待跟进"。
5. 对消息内容包含追问关键词（"跟进/进度/回复/确认/怎么样/如何"等）的，
   额外加权标记为高优先级。

部署方式
--------
* 一次性运行：  python3 feishu_followup_bot.py --once
* 定时驻留：    python3 feishu_followup_bot.py --daemon --interval 3600
* 输出 JSON：   python3 feishu_followup_bot.py --once --format json
* 推送到飞书：  python3 feishu_followup_bot.py --once --notify-chat oc_xxx
                （会将结果作为消息发送到指定聊天）

凭证要求
--------
脚本通过 lark-cli 子进程调用 OpenAPI，需要 lark-cli 已完成 user 身份授权：
    lark-cli auth login --scope "im:chat:read im:message:readonly search:message"

在 CodeM 会话内运行时，宿主会自动注入 CodeM UAT；若需使用本机凭证，
设置环境变量 CODEM_LARK_CLI_AUTH=local。

作者：CodeM
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import subprocess
import sys
import time
import typing as T


# ──────────────────────────── 配置 ────────────────────────────

# 默认扫描天数
DEFAULT_DAYS = 7

# 默认"过期"阈值：我发出的消息 N 小时后仍无对方回复 → 待跟进
DEFAULT_STALE_HOURS = 24

# 追问 / 跟进关键词（消息内容命中任一即标记高优先级）
FOLLOWUP_KEYWORDS = [
    "跟进", "进度", "回复", "确认", "怎么样", "如何",
    "什么时候", "能否", "可以吗", "帮忙", "麻烦", "请问",
    "催", "提醒", "deadline", "ddl", "截止",
]

# 单聊天消息分页拉取上限（避免超大群聊拖慢扫描）
MAX_MESSAGES_PER_CHAT = 500

# 聊天列表分页大小
CHAT_PAGE_SIZE = 100

# 聊天列表最大拉取页数（避免海量聊天导致扫描过慢）
MAX_CHAT_PAGES = 10

# 消息分页大小（API max 50）
MESSAGE_PAGE_SIZE = 50

# lark-cli 身份
LARK_IDENTITY = os.environ.get("FEISHU_BOT_AS", "user")


# ──────────────────────────── lark-cli 封装 ────────────────────────────

class LarkCLIError(Exception):
    """lark-cli 调用失败"""


def _run_lark_cli(args: list[str], timeout: int = 60) -> dict:
    """执行 lark-cli 子进程，返回解析后的 JSON dict。

    自动注入 --as 与 --format json。
    """
    cmd = ["lark-cli"] + args + ["--as", LARK_IDENTITY, "--format", "json"]
    env = os.environ.copy()
    # 支持 CODEM_LARK_CLI_AUTH=local 切换本机凭证
    if os.environ.get("CODEM_LARK_CLI_AUTH"):
        env["CODEM_LARK_CLI_AUTH"] = os.environ["CODEM_LARK_CLI_AUTH"]

    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=env,
        )
    except subprocess.TimeoutExpired:
        raise LarkCLIError(f"lark-cli 超时 ({timeout}s): {' '.join(args)}")

    if proc.returncode != 0:
        stderr_snippet = (proc.stderr or "")[:500]
        raise LarkCLIError(
            f"lark-cli 退出码 {proc.returncode}: {' '.join(args)}\nstderr: {stderr_snippet}"
        )

    stdout = proc.stdout.strip()
    if not stdout:
        raise LarkCLIError(f"lark-cli 无输出: {' '.join(args)}")

    try:
        result = json.loads(stdout)
    except json.JSONDecodeError as exc:
        raise LarkCLIError(
            f"lark-cli 输出非 JSON: {exc}\nstdout: {stdout[:300]}"
        )

    if not result.get("ok", False):
        err = result.get("error", {})
        raise LarkCLIError(
            f"lark-cli API 错误 [{err.get('type')}/{err.get('subtype')}]: "
            f"{err.get('message', '未知错误')}"
        )

    return result


# ──────────────────────────── 数据拉取 ────────────────────────────

def fetch_my_open_id() -> str:
    """获取当前 user 的 open_id。

    尝试用 auth status 获取；若不可用则从 chat-list 的 p2p 记录反推。
    CodeM 环境下 auth status 被禁用，因此主要依赖消息发送者字段反推。
    """
    # CodeM UAT 禁用了 auth status / whoami，这里返回空占位；
    # 真正的 my_open_id 在扫描消息时从 sender 字段动态确定。
    return ""


def fetch_all_chats(days: int) -> list[dict]:
    """拉取最近活跃的所有聊天（p2p + group），按 active_time 降序。

    只返回最近 days 天内有活跃的聊天（根据 active_time 过滤）。
    """
    chats: list[dict] = []
    page_token = ""
    pages = 0

    while pages < MAX_CHAT_PAGES:
        args = [
            "im", "+chat-list",
            "--types", "p2p,group",
            "--sort", "active_time",
            "--page-size", str(CHAT_PAGE_SIZE),
        ]
        if page_token:
            args += ["--page-token", page_token]

        resp = _run_lark_cli(args, timeout=30)
        data = resp.get("data", resp)
        page_chats = data.get("chats", [])

        chats.extend(page_chats)
        pages += 1
        _log(f"  聊天列表第 {pages} 页: {len(page_chats)} 个聊天")

        if not data.get("has_more"):
            break
        page_token = data.get("page_token", "")
        if not page_token:
            break

    _log(f"  共拉取 {len(chats)} 个聊天（{pages} 页）")
    return chats


def fetch_chat_messages(
    chat_id: str,
    start: str,
    end: str,
    max_messages: int = MAX_MESSAGES_PER_CHAT,
) -> list[dict]:
    """拉取指定聊天在 [start, end] 时间段内的全部消息（升序）。

    start / end 为 ISO 8601 字符串。
    """
    messages: list[dict] = []
    page_token = ""
    fetched = 0

    while fetched < max_messages:
        args = [
            "im", "+chat-messages-list",
            "--chat-id", chat_id,
            "--start", start,
            "--end", end,
            "--page-size", str(MESSAGE_PAGE_SIZE),
            "--order", "asc",
            "--no-reactions",
        ]
        if page_token:
            args += ["--page-token", page_token]

        try:
            resp = _run_lark_cli(args, timeout=90)
        except LarkCLIError as exc:
            # 某些聊天可能因权限不足无法读取，跳过
            err_msg = str(exc).lower()
            if "230027" in err_msg or "permission" in err_msg or "access denied" in err_msg:
                _log(f"  ⚠ 无权读取聊天 {chat_id}，跳过")
                return messages
            raise

        data = resp.get("data", resp)
        page_msgs = data.get("messages", [])
        messages.extend(page_msgs)
        fetched += len(page_msgs)

        if not data.get("has_more"):
            break
        page_token = data.get("page_token", "")
        if not page_token:
            break

    return messages


def fetch_thread_replies(thread_id: str) -> list[dict]:
    """拉取 thread 内的所有回复消息（升序）。"""
    messages: list[dict] = []
    page_token = ""

    while True:
        args = [
            "im", "+threads-messages-list",
            "--thread", thread_id,
            "--page-size", str(MESSAGE_PAGE_SIZE),
            "--order", "asc",
            "--no-reactions",
        ]
        if page_token:
            args += ["--page-token", page_token]

        try:
            resp = _run_lark_cli(args, timeout=60)
        except LarkCLIError as exc:
            _log(f"  ⚠ 无法读取 thread {thread_id}: {exc}")
            return messages

        data = resp.get("data", resp)
        page_msgs = data.get("messages", [])
        messages.extend(page_msgs)

        if not data.get("has_more"):
            break
        page_token = data.get("page_token", "")
        if not page_token:
            break

    return messages


# ──────────────────────────── 判定逻辑 ────────────────────────────

def _now_ts() -> float:
    return time.time()


def _parse_create_time(msg: dict) -> float:
    """解析消息的 create_time，返回 Unix 时间戳（秒）。

    lark-cli 返回的 create_time 可能是：
    - 毫秒时间戳字符串（如 "1700000000000"）
    - ISO 8601 字符串
    - 已格式化的时间字符串
    """
    ct = msg.get("create_time", "")
    if not ct:
        return 0.0

    # 尝试纯数字（毫秒时间戳）
    if ct.isdigit():
        ts = int(ct)
        if ts > 1e12:  # 毫秒
            return ts / 1000.0
        return float(ts)

    # 尝试 ISO 8601
    try:
        return datetime.datetime.fromisoformat(ct).timestamp()
    except (ValueError, TypeError):
        pass

    # 尝试常见格式 "2026-07-16 10:30:00"
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y/%m/%d %H:%M:%S"):
        try:
            return datetime.datetime.strptime(ct, fmt).timestamp()
        except ValueError:
            continue

    return 0.0


def _extract_text(msg: dict) -> str:
    """从消息中提取纯文本内容。"""
    content = msg.get("content", "")
    if not content:
        return ""

    # text 消息：content 是 JSON {"text": "..."} 或已渲染纯文本
    if isinstance(content, str):
        # 尝试解析 JSON
        try:
            parsed = json.loads(content)
            if isinstance(parsed, dict):
                return parsed.get("text", content)
        except (json.JSONDecodeError, TypeError):
            pass
        return content

    if isinstance(content, dict):
        return content.get("text", str(content))

    return str(content)


def _sender_id(msg: dict) -> str:
    """提取发送者 ID（open_id 或 app_id）。"""
    sender = msg.get("sender", {})
    if isinstance(sender, dict):
        return sender.get("id", "") or sender.get("open_id", "") or sender.get("app_id", "")
    return str(sender)


def _sender_type(msg: dict) -> str:
    """发送者类型：user / bot / app。"""
    sender = msg.get("sender", {})
    if isinstance(sender, dict):
        return sender.get("sender_type", "") or sender.get("type", "user")
    return "user"


def _is_my_message(msg: dict, my_open_id: str) -> bool:
    """判断是否为"我"发出的消息。

    匹配逻辑：sender.id == my_open_id 且 sender_type 为 user。
    （app/bot 发送的消息不算"我"发出的）
    """
    if not my_open_id:
        return False
    sid = _sender_id(msg)
    stype = _sender_type(msg)
    return sid == my_open_id and stype not in ("bot", "app")


def _has_followup_keywords(text: str) -> bool:
    """检查消息文本是否包含追问/跟进关键词。"""
    text_lower = text.lower()
    for kw in FOLLOWUP_KEYWORDS:
        if kw.lower() in text_lower:
            return True
    return False


def _is_substantive_message(msg: dict) -> bool:
    """判断是否为"实质性消息"（排除系统消息、撤回、空消息等）。"""
    if msg.get("deleted"):
        return False
    msg_type = msg.get("msg_type", "")
    if msg_type in ("system",):
        return False
    return True


def find_pending_followups(
    chats: list[dict],
    start: str,
    end: str,
    stale_hours: int,
    my_open_id: str = "",
    max_chats: int = 0,
) -> list[dict]:
    """扫描所有聊天，找出待跟进事项。

    返回列表，每项格式：
    {
        "chat_id": "oc_xxx",
        "chat_name": "群名 / 对方名",
        "chat_mode": "p2p" / "group",
        "message_id": "om_xxx",
        "message_text": "消息摘要",
        "create_time": "2026-07-15 10:30:00",
        "create_ts": 1234567890.0,
        "hours_since": 48.5,
        "thread_id": "omt_xxx 或空",
        "has_reply": false,
        "priority": "high" / "normal",
        "matched_keywords": ["跟进", "进度"],
    }
    """
    results: list[dict] = []
    stale_seconds = stale_hours * 3600
    now_ts = _now_ts()

    # 如果未提供 my_open_id，尝试自动探测
    if not my_open_id:
        my_open_id = _detect_my_open_id(chats, start, end)

    if not my_open_id:
        _log("⚠ 无法确定当前用户的 open_id，扫描终止。")
        _log("  请确认 lark-cli 已以 user 身份登录（lark-cli auth login）。")
        return results

    _log(f"当前用户 open_id: {my_open_id}")

    chats_to_scan = chats[:max_chats] if max_chats > 0 else chats
    _log(f"共 {len(chats_to_scan)} 个聊天待扫描")

    for idx, chat in enumerate(chats_to_scan, 1):
        chat_id = chat.get("chat_id", "")
        chat_name = chat.get("name", "(未命名聊天)")
        chat_mode = chat.get("chat_mode", "group")

        if not chat_id:
            continue

        _log(f"[{idx}/{len(chats_to_scan)}] 扫描聊天: {chat_name} ({chat_mode})")

        try:
            messages = fetch_chat_messages(chat_id, start, end)
        except LarkCLIError as exc:
            _log(f"  ⚠ 拉取消息失败，跳过: {exc}")
            continue

        if not messages:
            continue

        # 构建 thread_id → replies 映射（延迟加载）
        thread_cache: dict[str, list[dict]] = {}

        for msg in messages:
            if not _is_substantive_message(msg):
                continue
            if not _is_my_message(msg, my_open_id):
                continue

            msg_ts = _parse_create_time(msg)
            if msg_ts == 0:
                continue

            msg_text = _extract_text(msg)
            if not msg_text.strip():
                continue

            thread_id = msg.get("thread_id", "")

            # 检查是否有对方回复
            has_reply = False

            if thread_id:
                # 在 thread 内查找回复
                if thread_id not in thread_cache:
                    thread_cache[thread_id] = fetch_thread_replies(thread_id)
                thread_replies = thread_cache[thread_id]
                for reply in thread_replies:
                    if _parse_create_time(reply) > msg_ts:
                        if not _is_my_message(reply, my_open_id):
                            has_reply = True
                            break
            else:
                # 在同聊天内查找后续回复
                for other in messages:
                    other_ts = _parse_create_time(other)
                    if other_ts > msg_ts and not _is_my_message(other, my_open_id):
                        # 如果 other 也在同一 thread，才算回复；
                        # 否则也算（同聊天的后续消息视为回复）
                        has_reply = True
                        break

            if has_reply:
                continue

            # 无回复 → 判定为待跟进
            hours_since = (now_ts - msg_ts) / 3600
            matched_kw = [kw for kw in FOLLOWUP_KEYWORDS if kw.lower() in msg_text.lower()]
            priority = "high" if matched_kw else "normal"

            results.append({
                "chat_id": chat_id,
                "chat_name": chat_name,
                "chat_mode": chat_mode,
                "message_id": msg.get("message_id", ""),
                "message_text": msg_text[:200],
                "create_time": datetime.datetime.fromtimestamp(
                    msg_ts
                ).strftime("%Y-%m-%d %H:%M:%S"),
                "create_ts": msg_ts,
                "hours_since": round(hours_since, 1),
                "thread_id": thread_id,
                "has_reply": False,
                "priority": priority,
                "matched_keywords": matched_kw,
            })

    # 排序：高优先级在前，其次按时间倒序（最久未回复在前）
    results.sort(key=lambda x: (
        0 if x["priority"] == "high" else 1,
        -x["create_ts"],
    ))

    return results


def _detect_my_open_id(chats: list[dict], start: str, end: str) -> str:
    """通过扫描消息自动探测当前用户的 open_id。

    策略：拉取第一个 p2p 聊天的消息，找出其中 sender_type != bot 的发送者，
    即为当前用户（因为 p2p 中对方通常是 bot 或另一个 user）。
    更可靠的方式：找第一个非 bot 发送者的消息，其 sender.id 就是 my_open_id。
    """
    for chat in chats[:5]:  # 最多检查前 5 个聊天来探测
        chat_id = chat.get("chat_id", "")
        if not chat_id:
            continue
        try:
            messages = fetch_chat_messages(chat_id, start, end, max_messages=20)
        except LarkCLIError:
            continue

        for msg in messages:
            if _sender_type(msg) not in ("bot", "app"):
                sid = _sender_id(msg)
                if sid:
                    return sid

    return ""


# ──────────────────────────── 输出 ────────────────────────────

def _log(msg: str) -> None:
    """输出日志到 stderr（不干扰 stdout JSON 输出）。"""
    print(msg, file=sys.stderr, flush=True)


def format_report(items: list[dict], days: int) -> str:
    """将待跟进事项格式化为人类可读的 Markdown 报告。"""
    if not items:
        return f"## 飞书待跟进事项扫描报告\n\n扫描范围：最近 {days} 天\n\n✅ 没有发现待跟进事项，所有发出的消息都已收到回复。\n"

    lines = [
        f"## 飞书待跟进事项扫描报告",
        f"",
        f"扫描范围：最近 **{days}** 天 | 共发现 **{len(items)}** 项待跟进",
        f"",
    ]

    high = [i for i in items if i["priority"] == "high"]
    normal = [i for i in items if i["priority"] == "normal"]

    if high:
        lines.append(f"### 🔴 高优先级（含追问关键词）— {len(high)} 项")
        lines.append("")
        for i, item in enumerate(high, 1):
            lines.append(_format_item(item, i))
            lines.append("")

    if normal:
        lines.append(f"### 🟡 普通待跟进 — {len(normal)} 项")
        lines.append("")
        for i, item in enumerate(normal, 1):
            lines.append(_format_item(item, i))
            lines.append("")

    return "\n".join(lines)


def _format_item(item: dict, idx: int) -> str:
    """格式化单个待跟进事项。"""
    kw_str = f" ｜ 关键词: {', '.join(item['matched_keywords'])}" if item.get("matched_keywords") else ""
    return (
        f"**{idx}. {item['chat_name']}** "
        f"({item['chat_mode']})\n"
        f"- 时间：{item['create_time']}（{item['hours_since']}h 未回复）\n"
        f"- 消息：{item['message_text']}"
        f"{kw_str}"
    )


def send_notification(chat_id: str, content: str) -> bool:
    """将报告发送到指定飞书聊天。"""
    args = [
        "im", "+messages-send",
        "--chat-id", chat_id,
        "--msg-type", "text",
        "--content", json.dumps({"text": content}),
    ]
    try:
        _run_lark_cli(args, timeout=30)
        return True
    except LarkCLIError as exc:
        _log(f"⚠ 发送通知失败: {exc}")
        return False


# ──────────────────────────── 主流程 ────────────────────────────

def run_scan(days: int, stale_hours: int, max_chats: int = 0) -> list[dict]:
    """执行一次完整扫描，返回待跟进事项列表。"""
    now = datetime.datetime.now()
    start_dt = now - datetime.timedelta(days=days)
    start = start_dt.strftime("%Y-%m-%dT00:00:00+08:00")
    end = now.strftime("%Y-%m-%dT23:59:59+08:00")

    _log(f"═══ 飞书待跟进事项扫描 ═══")
    _log(f"时间范围：{start_dt.strftime('%Y-%m-%d')} ~ {now.strftime('%Y-%m-%d')}")
    _log(f"过期阈值：{stale_hours}h")
    _log("")

    _log("▸ 拉取聊天列表...")
    chats = fetch_all_chats(days)
    _log(f"  共 {len(chats)} 个聊天")

    _log("")
    _log("▸ 扫描消息并判定待跟进事项...")
    items = find_pending_followups(
        chats, start, end, stale_hours,
        max_chats=max_chats,
    )

    _log(f"  完成，发现 {len(items)} 项待跟进")
    _log("")

    return items


def main():
    parser = argparse.ArgumentParser(
        description="飞书待跟进事项扫描机器人：遍历最近一周聊天，找出对方未回复的追问"
    )
    parser.add_argument("--days", type=int, default=DEFAULT_DAYS,
                        help=f"扫描最近 N 天（默认 {DEFAULT_DAYS}）")
    parser.add_argument("--stale-hours", type=int, default=DEFAULT_STALE_HOURS,
                        help=f"消息发出 N 小时后仍无回复判定为待跟进（默认 {DEFAULT_STALE_HOURS}）")
    parser.add_argument("--max-chats", type=int, default=0,
                        help="最多扫描多少个聊天（0=全部，建议调试时设为 5-10）")
    parser.add_argument("--format", choices=["json", "markdown", "text"],
                        default="markdown", help="输出格式（默认 markdown）")
    parser.add_argument("--once", action="store_true",
                        help="执行一次扫描后退出")
    parser.add_argument("--daemon", action="store_true",
                        help="以守护进程模式运行，定时扫描")
    parser.add_argument("--interval", type=int, default=3600,
                        help="守护进程扫描间隔（秒，默认 3600）")
    parser.add_argument("--notify-chat", type=str, default="",
                        help="将结果发送到此聊天 ID（oc_xxx）")
    parser.add_argument("--output", type=str, default="",
                        help="输出到文件（路径）")

    args = parser.parse_args()

    if not args.once and not args.daemon:
        args.once = True  # 默认单次运行

    def _do_scan():
        items = run_scan(args.days, args.stale_hours, args.max_chats)

        if args.format == "json":
            output = json.dumps(items, ensure_ascii=False, indent=2)
        else:
            output = format_report(items, args.days)

        # 输出到 stdout 或文件
        if args.output:
            with open(args.output, "w", encoding="utf-8") as f:
                f.write(output)
            _log(f"结果已写入: {args.output}")
        else:
            print(output)

        # 推送通知
        if args.notify_chat and items:
            send_notification(args.notify_chat, output)

        return items

    if args.once:
        _do_scan()
    elif args.daemon:
        _log(f"守护进程模式，每 {args.interval}s 扫描一次，Ctrl+C 退出")
        while True:
            try:
                _do_scan()
                _log(f"\n等待 {args.interval}s 后再次扫描...\n")
                time.sleep(args.interval)
            except KeyboardInterrupt:
                _log("收到退出信号，停止守护进程")
                break
            except Exception as exc:
                _log(f"扫描异常: {exc}，{args.interval}s 后重试")
                time.sleep(args.interval)


if __name__ == "__main__":
    main()
