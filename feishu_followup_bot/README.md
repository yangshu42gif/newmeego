# 飞书待跟进事项扫描机器人

> 遍历你最近一周的所有飞书聊天（P2P + 群聊），自动找出"你发出了消息但对方至今未回复"的待跟进事项。

## 工作原理

1. **拉取聊天列表** — 通过 `lark-cli im +chat-list` 获取你参与的所有聊天（P2P + 群聊），按最近活跃时间排序。
2. **拉取消息** — 对每个聊天，通过 `lark-cli im +chat-messages-list` 拉取指定时间窗口内的全部消息。
3. **判定待跟进** — 对每条"你发出的"消息，检查同一聊天 / 同一 thread 中，在该消息之后是否存在"非你发送"的回复：
   - 若消息在 thread 中（有 `thread_id`），优先检查 thread 内的回复。
   - 否则检查同聊天内时间戳更晚的消息。
4. **过期阈值** — 超过 `--stale-hours`（默认 24h）仍无对方回复，判定为"待跟进"。
5. **优先级标记** — 消息内容命中追问关键词（"跟进/进度/回复/确认/怎么样"等）的，标记为高优先级 🔴。

## 前置条件

### 1. 安装 lark-cli

```bash
npm install -g lark-cli
```

### 2. 完成 user 身份授权

脚本需要以 **user 身份** 读取你的聊天记录，首次使用需登录授权：

```bash
lark-cli auth login --scope "im:chat:read im:message:readonly search:message"
```

授权页面会在终端输出可点击的链接，在飞书中打开即可完成授权。

> **CodeM 会话内运行**：宿主会自动注入 CodeM UAT。若 UAT 缺少消息读取权限（报错 `230027`），可使用本机凭证：
> ```bash
> CODEM_LARK_CLI_AUTH=local python3 feishu_followup_bot.py --once
> ```

## 使用方法

### 单次扫描

```bash
# 默认扫描最近 7 天，24h 未回复 = 待跟进
python3 feishu_followup_bot.py --once

# 自定义天数和阈值
python3 feishu_followup_bot.py --once --days 14 --stale-hours 48

# 输出 JSON 格式（便于程序处理）
python3 feishu_followup_bot.py --once --format json

# 限制扫描聊天数（调试时推荐）
python3 feishu_followup_bot.py --once --max-chats 5

# 结果写入文件
python3 feishu_followup_bot.py --once --output report.md
```

### 守护进程模式（定时扫描）

```bash
# 每小时扫描一次，持续运行
python3 feishu_followup_bot.py --daemon --interval 3600

# 每 30 分钟扫描 + 结果推送到指定飞书聊天
python3 feishu_followup_bot.py --daemon --interval 1800 --notify-chat oc_xxxxx
```

### 完整参数

```
--days N          扫描最近 N 天（默认 7）
--stale-hours N   消息发出 N 小时后仍无回复判定为待跟进（默认 24）
--max-chats N     最多扫描多少个聊天（0=全部，调试时建议设 5-10）
--format FMT      输出格式：markdown / json / text（默认 markdown）
--once            执行一次扫描后退出
--daemon          守护进程模式，定时扫描
--interval N      守护进程扫描间隔秒数（默认 3600）
--notify-chat ID  将结果发送到此聊天 ID（oc_xxx）
--output PATH     输出到文件
```

## 输出示例

```markdown
## 飞书待跟进事项扫描报告

扫描范围：最近 **7** 天 | 共发现 **3** 项待跟进

### 🔴 高优先级（含追问关键词）— 2 项

**1. 项目推进群** (group)
- 时间：2026-07-14 15:30:00（49.5h 未回复）
- 消息：@张三 上次说的接口文档跟进一下，什么时候能给？ ｜ 关键词: 跟进, 什么时候

**2. 李四** (p2p)
- 时间：2026-07-13 10:00:00（72.0h 未回复）
- 消息：帮忙确认下那个 bug 修复进度 ｜ 关键词: 帮忙, 确认, 进度

### 🟡 普通待跟进 — 1 项

**1. 技术讨论群** (group)
- 时间：2026-07-15 09:00:00（25.0h 未回复）
- 消息：这个方案大家看看有没有问题
```

## 部署建议

### 方式一：本地 cron 定时

```bash
# 每天早上 9 点扫描，结果发送到自己的私聊机器人
# crontab -e
0 9 * * * cd /path/to/feishu_followup_bot && python3 feishu_followup_bot.py --once --notify-chat oc_xxx >> /var/log/feishu_followup.log 2>&1
```

### 方式二：服务器守护进程

```bash
# 使用 systemd 或 nohup 长驻运行
nohup python3 feishu_followup_bot.py --daemon --interval 3600 --notify-chat oc_xxx > followup.log 2>&1 &
```

### 方式三：CodeM 会话内临时运行

```bash
! CODEM_LARK_CLI_AUTH=local python3 feishu_followup_bot.py --once --max-chats 5
```

## 判定逻辑说明

| 判定维度 | 规则 |
|---------|------|
| **我的消息** | 发送者 ID = 当前 user 的 open_id，且 sender_type ≠ bot |
| **对方回复** | 同一聊天或同一 thread 中，时间戳晚于我的消息的非我消息 |
| **待跟进** | 我发出消息后超过 `stale-hours`（默认 24h）仍无对方回复 |
| **高优先级** | 消息内容命中追问关键词（跟进/进度/回复/确认/催/deadline 等） |
| **排除项** | 系统消息、已撤回消息、空消息不计入 |

## 注意事项

- **权限要求**：需要 `im:chat:read`（读聊天列表）和 `im:message:readonly`（读消息）权限。
- **API 限流**：lark-cli 内置限流处理，但扫描大量聊天仍可能较慢。调试时建议先用 `--max-chats 5` 测试。
- **Thread 展开**：对于有 thread_id 的消息，脚本会额外调用 `im +threads-messages-list` 获取 thread 内回复，这会增加 API 调用次数。
- **P2P 聊天**：bot 身份无法列出 P2P 聊天，脚本默认使用 user 身份运行。
- **隐私**：所有数据仅在本地处理，不会上传到任何第三方服务。
