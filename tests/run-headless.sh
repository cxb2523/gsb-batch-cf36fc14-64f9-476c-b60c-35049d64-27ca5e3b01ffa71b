#!/usr/bin/env bash
# PhotoWeaver 无头测试运行器
# 用本机 Chrome/Edge 的 headless 模式跑 tests/harness.html，解析 DOM 中的测试结果。
# 不依赖 Node/Python；样例图片由测试页内的 canvas 自造。
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HARNESS="$SCRIPT_DIR/harness.html"

# 允许通过环境变量指定浏览器，否则按常见安装位置探测
find_browser() {
  if [ -n "${CHROME_BIN:-}" ] && [ -x "${CHROME_BIN:-}" ]; then echo "$CHROME_BIN"; return; fi
  local candidates=(
    "/c/Program Files/Google/Chrome/Application/chrome.exe"
    "/c/Program Files (x86)/Google/Chrome/Application/chrome.exe"
    "/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
    "/c/Program Files/Microsoft/Edge/Application/msedge.exe"
    "/usr/bin/google-chrome"
    "/usr/bin/chromium"
    "/usr/bin/chromium-browser"
  )
  for c in "${candidates[@]}"; do
    if [ -x "$c" ]; then echo "$c"; return; fi
  done
}

BROWSER="$(find_browser)"
if [ -z "$BROWSER" ]; then
  echo "ERROR: 未找到 Chrome/Edge，可设置 CHROME_BIN 环境变量指定浏览器路径" >&2
  exit 2
fi
echo "使用浏览器: $BROWSER"

PROFILE="$(mktemp -d)"
trap 'rm -rf "$PROFILE"' EXIT

run_page() {
  local page="$1"
  local label="$2"
  local url
  case "$page" in
    /[a-zA-Z]/*)
      local drive rest
      drive="$(echo "$page" | cut -c2 | tr '[:lower:]' '[:upper:]')"
      rest="$(echo "$page" | cut -c3-)"
      url="file:///$drive:$rest" ;;
    *)
      url="file://$page" ;;
  esac
  echo "== $label: $url"
  local dump
  dump="$(mktemp)"
  "$BROWSER" \
    --headless=new \
    --disable-gpu \
    --no-sandbox \
    --allow-file-access-from-files \
    --window-size=1280,900 \
    --user-data-dir="$PROFILE" \
    --virtual-time-budget=20000 \
    --dump-dom \
    "$url" > "$dump" 2>/dev/null

  grep -o '<div class="pass">[^<]*</div>\|<div class="fail">[^<]*</div>\|<div class="info">[^<]*</div>' "$dump" \
    | sed -e 's/<[^>]*>//g' || true

  local summary
  summary="$(grep -o 'SUMMARY [0-9]* passed / [0-9]* failed[^<]*' "$dump" | head -1)"
  echo "----------------------------------------"
  echo "$summary"
  rm -f "$dump"

  local p f
  p="$(echo "$summary" | sed -n 's/.*SUMMARY \([0-9]*\) passed.*/\1/p')"
  f="$(echo "$summary" | sed -n 's/.*\/ \([0-9]*\) failed.*/\1/p')"
  if [ -z "$p" ]; then
    echo "!! $label 未检测到测试汇总（页面可能未跑完）" >&2
    return 3
  fi
  TOTAL_PASSED=$((TOTAL_PASSED + p))
  TOTAL_FAILED=$((TOTAL_FAILED + f))
  [ "$f" = "0" ] || return 1
  return 0
}

TOTAL_PASSED=0
TOTAL_FAILED=0

run_page "$HARNESS" "模块与端到端测试" || true
run_page "$SCRIPT_DIR/smoke.html" "真实 index.html 冒烟测试" || true

echo "========================================"
echo "总计: $TOTAL_PASSED passed / $TOTAL_FAILED failed"
[ "$TOTAL_FAILED" = "0" ] || exit 1
exit 0
