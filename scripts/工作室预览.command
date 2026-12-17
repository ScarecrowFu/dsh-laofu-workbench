#!/bin/zsh
# Preview the integration build without opening the regular desktop data root.
set -eu
root="${0:A:h:h}"
app="$root/.tooling/artifacts/community/mac-arm64/mac-arm64/LaoFuWorkbench.app"
if [[ ! -x "$app/Contents/MacOS/LaoFuWorkbench" ]]; then
  echo '尚未生成本机预览应用。请先完成 macOS arm64 社区版目录构建。'
  exit 1
fi
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
export LWB_PRODUCT_HOME="$HOME/Library/Application Support/LaoFuWorkbench-Studio-Preview"
unset DSH_HOME LWB_DSH_HOME LWB_PACK_STATE_DIR LWB_PACK_REGISTRY LWB_PROFILE_DIR LWB_PACK_RUNTIME_DIR LWB_PACKS_DIR ELECTRON_RUN_AS_NODE
chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
if [[ -x "$chrome" ]]; then export LWB_REMOTION_BROWSER_EXECUTABLE="$chrome"; fi
mkdir -p "$LWB_PRODUCT_HOME"
exec "$app/Contents/MacOS/LaoFuWorkbench"
