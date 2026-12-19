#!/usr/bin/env bash
# Render synthetic diffs under Ink, without loading a real repository or profile.
set -euo pipefail
cd "$(dirname "$0")/.."
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
for width in 48 88 144; do
  dir="$temp/$width"
  mkdir "$dir"
  if ! env -i PATH="$HOME/.bun/bin:/usr/bin:/bin" HOME="$dir" TMPDIR="$dir" \
      NODE_ENV=test TEST_WIDTH="$width" DISABLE_TELEMETRY=1 \
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
      timeout 25s bun run trials/diff-view.tsx > "$dir/log" 2>&1; then
    head -c 2500 "$dir/log" >&2
    exit 1
  fi
  printf '%s columns · ' "$width"
  grep '^PASS:' "$dir/log"
done
mkdir "$temp/panel"
env -i PATH="$HOME/.bun/bin:/usr/bin:/bin" HOME="$temp/panel" TMPDIR="$temp/panel" \
  NODE_ENV=test DISABLE_TELEMETRY=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  timeout 25s bun run trials/diff-panel.tsx
for fixture in ok fail; do
  env -i PATH="$HOME/.bun/bin:/usr/bin:/bin" HOME="$temp/panel" TMPDIR="$temp/panel" \
    NODE_ENV=test DISABLE_TELEMETRY=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    timeout 25s bun run trials/refresh.tsx "$fixture"
done
