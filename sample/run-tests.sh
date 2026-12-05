#!/usr/bin/env bash
# Runs the DOMRander verification suites in headless Chrome and prints
# their results. Requires Google Chrome on Windows and Git Bash.
set -u

CHROME="/c/Program Files/Google/Chrome/Application/chrome.exe"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WIN_ROOT="$(cygpath -w "$REPO_ROOT" | sed 's/\\/\//g')"
PROFILE_ROOT="$(mktemp -d)"

dump() {
    local page="$1"
    local profile="$PROFILE_ROOT/$2"
    local budget="${3:-30000}"

    "$CHROME" \
        --headless=new \
        --disable-gpu \
        --no-sandbox \
        --disable-dev-shm-usage \
        --user-data-dir="$profile" \
        --virtual-time-budget="$budget" \
        --dump-dom \
        "file:///$WIN_ROOT/sample/$page" 2>/dev/null
}

echo "### 1. Engine / image-rendering self-check (13 assertions) ###"
dump "index.html#autoselftest" "profile-selfcheck" 30000 \
    | tr '\n' ' ' \
    | grep -oE '(PASS|FAIL)  [^<]+|Self-check finished: [^<]+'

echo
echo "### 2. Playground sequence-guard / PNG freshness (8 assertions) ###"
dump "test-playground.html" "profile-playground" 15000 \
    | tr '\n' ' ' \
    | grep -oE '(PASS|FAIL) [^<]+' \
    | sed 's/^ *//'

echo
echo "### 3. Rapid-click stress test ###"
dump "index.html#autostress" "profile-stress" 30000 \
    | tr '\n' ' ' \
    | grep -oE '(sequence guard|newest canvas pixels|sequence accounting): (PASS|FAIL)[^<]*'

echo
echo "Done."
