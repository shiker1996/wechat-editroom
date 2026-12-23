#!/usr/bin/env bash
# scripts/runtime/start-workbench.ps1 的 Linux/macOS 对应版本。
# 用法: scripts/runtime/start-workbench.sh [--port 4317] [--no-browser] [--demo] [--demo-production]
set -e
cd "$(dirname "$0")/../.."
PORT=""
NO_BROWSER=0
DEMO=0
DEMO_PRODUCTION=0
while [ $# -gt 0 ]; do
  case "$1" in
    --port|-p) PORT="$2"; shift 2 ;;
    --no-browser) NO_BROWSER=1; shift ;;
    --demo) DEMO=1; shift ;;
    --demo-production) DEMO=1; DEMO_PRODUCTION=1; shift ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

health_ok() { curl -fsS --max-time 2 "$HEALTH" >/dev/null 2>&1; }

# shellcheck source=scripts/runtime/ensure-node.sh
. "$(dirname "$0")/ensure-node.sh"
ensure_node || exit 1
if [ -z "$PORT" ]; then PORT=$(node scripts/runtime/resolve-workbench-port.mjs); fi
case "$PORT" in ''|*[!0-9]*) echo '端口必须为 1–65535 的整数。' >&2; exit 2 ;; esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then echo '端口必须为 1–65535 的整数。' >&2; exit 2; fi
ADDRESS="http://127.0.0.1:$PORT/"
HEALTH="${ADDRESS}api/overview"
node scripts/runtime/check-env.mjs || { echo "环境检测未通过，请根据上方提示处理（或运行 scripts/runtime/setup.mjs）。" >&2; exit 1; }

if ! health_ok; then
  if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -q ":$PORT "; then
    echo "端口 $PORT 已被其他进程占用，请先停止该进程（旧工作台可运行 scripts/runtime/stop-workbench.sh）。" >&2
    exit 1
  fi
  mkdir -p logs
  NODE_ARGS=(scripts/runtime/start-server.mjs)
  if [ "$DEMO" -eq 1 ]; then NODE_ARGS+=(--demo); fi
  if [ "$DEMO_PRODUCTION" -eq 1 ]; then NODE_ARGS+=(--demo-production); fi
  WORKBENCH_PORT="$PORT" nohup node "${NODE_ARGS[@]}" >>logs/workbench.log 2>>logs/workbench.error.log &
  echo "$!" > logs/workbench.pid
  deadline=$((SECONDS + 45))
  while [ $SECONDS -lt $deadline ] && ! health_ok; do sleep 0.5; done
  if ! health_ok; then
    echo "工作台 45 秒内未能启动。最近的错误日志：" >&2
    tail -20 logs/workbench.error.log 2>/dev/null >&2 || true
    exit 1
  fi
fi

if [ "$NO_BROWSER" -eq 0 ]; then
  if command -v xdg-open >/dev/null 2>&1; then xdg-open "$ADDRESS" >/dev/null 2>&1 &
  elif command -v open >/dev/null 2>&1; then open "$ADDRESS" >/dev/null 2>&1 &
  fi
fi
echo "工作台已就绪: $ADDRESS"
