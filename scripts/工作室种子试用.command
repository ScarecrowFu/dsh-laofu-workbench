#!/bin/zsh
# Trial a freshly built integration preview in its own data root and on its own
# loopback port, so it can run beside the regular preview and the product app.
set -eu
root="${0:A:h:h}"
app="$root/.tooling/artifacts/community/mac-arm64/mac-arm64/LaoFuWorkbench.app"
if [[ ! -x "$app/Contents/MacOS/LaoFuWorkbench" ]]; then
  echo '尚未生成本机预览应用。请先完成 macOS arm64 社区版目录构建。'
  exit 1
fi

# A launcher started from Finder inherits little more than the login shell, and
# may have been started from inside another Electron app. Drop every override
# that could redirect this trial into an existing data root, profile, or Node
# mode before setting the two values this launcher owns.
for name in ${(k)parameters}; do
  case "$name" in
    LWB_*|DSH_*|ELECTRON_*|NODE_OPTIONS|NODE_PATH) unset "$name" ;;
  esac
done

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
export LWB_PRODUCT_HOME="$HOME/Library/Application Support/LaoFuWorkbench-Studio-Seed"
mkdir -p "$LWB_PRODUCT_HOME"

# Ask the kernel for a free loopback port twice in a row, so the one published
# below was free at selection time. The window between selection and the app's
# own bind is unavoidable; an ephemeral port keeps it away from every fixed
# preview port.
pick_port() {
  local port=''
  if command -v python3 >/dev/null 2>&1; then
    port=$(python3 -I -c '
import socket, sys
for _ in range(8):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind(("127.0.0.1", 0))
        candidate = s.getsockname()[1]
    finally:
        s.close()
    check = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        check.bind(("127.0.0.1", candidate))
    except OSError:
        continue
    finally:
        check.close()
    print(candidate)
    sys.exit(0)
sys.exit(1)
' 2>/dev/null) || true
  fi
  if [[ -z "$port" ]] && command -v node >/dev/null 2>&1; then
    port=$(node -e '
const net = require("node:net")
const probe = port => new Promise((resolve, reject) => {
  const server = net.createServer()
  server.once("error", reject)
  server.listen({ host: "127.0.0.1", port }, () => {
    const chosen = server.address().port
    server.close(() => resolve(chosen))
  })
})
;(async () => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let candidate
    try { candidate = await probe(0) } catch { continue }
    try { await probe(candidate) } catch { continue }
    console.log(candidate)
    return
  }
  process.exit(1)
})().catch(() => process.exit(1))
' 2>/dev/null) || true
  fi
  print -r -- "$port"
}

port=$(pick_port)
if [[ -z "$port" || "$port" != <-> ]] || (( port < 1024 || port > 65535 || port == 19487 || port == 3080 )); then
  echo '无法为种子试用找到独立的回环端口，请重试。'
  exit 1
fi
export LWB_DESKTOP_PORT="$port"

chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
if [[ -x "$chrome" ]]; then export LWB_REMOTION_BROWSER_EXECUTABLE="$chrome"; fi
exec "$app/Contents/MacOS/LaoFuWorkbench"