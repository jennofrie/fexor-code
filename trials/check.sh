#!/usr/bin/env bash
# Isolated local regression checks. No launcher profiles or provider keys needed.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/home" "$scratch/tmp"
trial_path="$HOME/.bun/bin:$PWD/node_modules/@anthropic-ai/claude-agent-sdk/vendor/ripgrep/x64-linux:/usr/bin:/bin"
run_clean() {
  env -i PATH="$trial_path" HOME="$scratch/home" TMPDIR="$scratch/tmp" \
    DISABLE_TELEMETRY=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    timeout 90s "$@"
}
run_clean bun run trials/executor.mjs
run_clean python3 trials/proxy_stream_test.py
run_clean bun run trials/agents-instructions.ts
for fixture in memory wire cache skills sdk dirs send; do
  run_clean env NODE_ENV=test bun run "trials/$fixture.ts"
done
for mode in unknown abort repeat aggregate throw empty double late fallback; do
  run_clean timeout 5s bun run trials/schedule.mjs "$mode"
done
if [[ "${1:-}" == "--suite" ]]; then
  mapfile -t tests < <(git ls-files '*.test.ts'; git ls-files --others --exclude-standard '*.test.ts')
  run_clean bun test "${tests[@]}"
fi
