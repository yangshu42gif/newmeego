#!/usr/bin/env bash
set -euo pipefail

# 飞书待跟进事项机器人 - 本机 macOS 定时部署脚本
# 通过 launchd 配置每天定时运行

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BOT_SCRIPT="$SCRIPT_DIR/feishu_followup_bot.py"
PLIST_LABEL="com.yangshu42.feishu-followup-bot"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_LABEL}.plist"
LOG_DIR="$SCRIPT_DIR/logs"

echo "═══ 飞书待跟进事项机器人 - 本机部署 ═══"
echo ""

# 1. 检查依赖
echo "▸ 检查依赖..."
if ! command -v python3 &>/dev/null; then
    echo "  ✗ python3 未安装"
    exit 1
fi
echo "  ✓ python3: $(python3 --version)"

if ! command -v lark-cli &>/dev/null; then
    echo "  ✗ lark-cli 未安装，正在安装..."
    npm install -g lark-cli
fi
echo "  ✓ lark-cli: $(lark-cli --version 2>/dev/null || echo 'installed')"
echo ""

# 2. 检查 lark-cli 授权状态
echo "▸ 检查 lark-cli 授权..."
AUTH_STATUS=$(lark-cli auth status --json 2>/dev/null || echo '{}')
USER_READY=$(echo "$AUTH_STATUS" | python3 -c "
import sys,json
try:
    d=json.load(sys.stdin)
    print(d.get('identities',{}).get('user',{}).get('available',False))
except: print(False)
" 2>/dev/null || echo "False")

if [ "$USER_READY" != "True" ] && [ "$USER_READY" != "true" ]; then
    echo "  ⚠ lark-cli user 身份未授权"
    echo "  机器人需要 user 身份读取你的聊天记录"
    echo ""
    echo "  请运行以下命令完成授权："
    echo "    lark-cli auth login --scope \"im:chat:read im:message:readonly search:message\""
    echo ""
    echo "  授权后重新运行此部署脚本。"
    exit 1
fi
echo "  ✓ lark-cli user 身份已授权"
echo ""

# 3. 配置参数
HOUR="${1:-9}"
MINUTE="${2:-0}"
NOTIFY_CHAT="${3:-}"

echo "▸ 配置定时任务..."
echo "  运行时间: 每天 ${HOUR}:${MINUTE}"
if [ -n "$NOTIFY_CHAT" ]; then
    echo "  结果推送: 推送到聊天 ${NOTIFY_CHAT}"
else
    echo "  结果推送: 输出到日志文件"
fi
echo ""

# 4. 创建日志目录
mkdir -p "$LOG_DIR"

# 5. 生成 launchd plist
echo "▸ 生成 launchd 配置..."

# 构建 notify-chat 参数（如果指定了推送目标）
NOTIFY_ARGS=""
if [ -n "$NOTIFY_CHAT" ]; then
    NOTIFY_ARGS="        <string>--notify-chat</string>
        <string>${NOTIFY_CHAT}</string>"
fi

cat > "$PLIST_PATH" << PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${PLIST_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/bin/python3</string>
        <string>${BOT_SCRIPT}</string>
        <string>--once</string>
        <string>--days</string>
        <string>7</string>
        <string>--stale-hours</string>
        <string>24</string>
        <string>--format</string>
        <string>markdown</string>
${NOTIFY_ARGS}
    </array>
    <key>StartCalendarInterval</key>
    <dict>
        <key>Hour</key>
        <integer>${HOUR}</integer>
        <key>Minute</key>
        <integer>${MINUTE}</integer>
    </dict>
    <key>StandardOutPath</key>
    <string>${LOG_DIR}/stdout.log</string>
    <key>StandardErrorPath</key>
    <string>${LOG_DIR}/stderr.log</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
        <key>HOME</key>
        <string>${HOME}</string>
    </dict>
    <key>WorkingDirectory</key>
    <string>${SCRIPT_DIR}</string>
</dict>
</plist>
PLIST_EOF

echo "  ✓ 配置文件: $PLIST_PATH"
echo ""

# 6. 加载 launchd 任务
echo "▸ 加载定时任务..."
launchctl unload "$PLIST_PATH" 2>/dev/null || true
launchctl load "$PLIST_PATH" 2>&1
echo "  ✓ 已加载"
echo ""

# 7. 验证
echo "▸ 验证..."
if launchctl list | grep -q "$PLIST_LABEL"; then
    echo "  ✓ 定时任务已生效"
else
    echo "  ✗ 加载失败，请检查 plist 配置"
    exit 1
fi
echo ""

echo "═══ 部署完成 ═══"
echo ""
echo "定时任务已配置：每天 ${HOUR}:${MINUTE} 自动扫描"
echo "日志目录: $LOG_DIR"
echo ""
echo "管理命令："
echo "  查看状态: launchctl list | grep feishu-followup"
echo "  立即运行: cd $SCRIPT_DIR && python3 feishu_followup_bot.py --once"
echo "  停止任务: launchctl unload $PLIST_PATH"
echo "  重新加载: launchctl load $PLIST_PATH"
echo "  查看日志: tail -f $LOG_DIR/stderr.log"
