#!/bin/zsh
# fexor-code isolated launcher — DeepSeek-V4.1-Flash 1017 / V4 Pro, effort max
# https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code
#
# Live API IDs (verified 2026-10-29 against api-docs.deepseek.com):
#   deepseek-flash     -> DeepSeek-V4.1-Flash 1017 (drop-in; same params/pricing)
#   deepseek-v4-pro    -> DeepSeek V4 Pro
# Context is 1,048,576 tokens. Retired names (deepseek-v4-flash,
# deepseek-v4-flash-vision-exp) still route to 1017 at Flash rates.
# There is no published deepseek-v4.1-pro ID; Pro is deepseek-v4-pro.
# Fexor binary reports 2.1.312 (official Claude Code we track).
#
# Default (official Claude Code mapping):
#   main/opus/sonnet = deepseek-flash[1m]
#   haiku/subagents  = deepseek-flash
#   effort           = max
#   context budget   = 1048576
#   compact window   = 786432
#
# Isolated from official Claude Code (~/.claude) and ~/Desktop/claude.
#
# Usage:
#   ./launch-deepseek.sh                          # V4.1-Flash 1017 1M, effort max
#   ./launch-deepseek.sh --model deepseek-v4-pro  # V4 Pro 1M, effort max
#   ./launch-deepseek.sh -p "explain this repo"
#   DEEPSEEK_VARIANT=pro ./launch-deepseek.sh
#   DEEPSEEK_MAX_OUTPUT_TOKENS=384000 ./launch-deepseek.sh
#
# To add a shell alias:
#   echo 'alias fexor-deepseek="~/Desktop/Github/fexor-code-main/launch-deepseek.sh"' >> ~/.zshrc

export CLAUDE_CONFIG_DIR="$HOME/.fexor-code"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

DEEPSEEK_FLASH_MAIN="deepseek-flash[1m]"
DEEPSEEK_FLASH_BARE="deepseek-flash"
DEEPSEEK_FLASH_NAME="DeepSeek-V4.1-Flash 1017"
DEEPSEEK_PRO_MAIN="deepseek-v4-pro[1m]"
DEEPSEEK_PRO_BARE="deepseek-v4-pro"
DEEPSEEK_PRO_NAME="DeepSeek V4 Pro"

# macOS stat -f reports the key file mode; GNU stat -c on Linux.
file_mode() {
  if [[ "$(uname -s)" == "Darwin" ]]; then
    stat -f '%OLp' "$1" 2>/dev/null || true
  else
    stat -c '%a' "$1" 2>/dev/null || true
  fi
}

has_arg() {
  local needle="$1"
  shift
  for arg in "$@"; do
    if [[ "$arg" == "$needle" || "$arg" == "$needle="* ]]; then
      return 0
    fi
  done
  return 1
}

# flash | pro. Wire IDs only: deepseek-flash and deepseek-v4-pro.
# 1017 / v4.1-flash / retired v4-flash aliases all select Flash.
selected_family() {
  local raw="${DEEPSEEK_MODEL:-${DEEPSEEK_VARIANT:-flash}}"
  local i=1
  while (( i <= $# )); do
    local arg="${@[$i]}"
    if [[ "$arg" == "--model="* ]]; then
      raw="${arg#--model=}"
    elif [[ "$arg" == "--model" && $i -lt $# ]]; then
      raw="${@[$((i + 1))]}"
    fi
    (( i++ ))
  done
  case "${raw:l}" in
    pro|deepseek-pro|deepseek-v4-pro|deepseek-v4-pro\[1m\]|v4-pro|v4.1-pro|v41-pro|deepseek-v4.1-pro|deepseek-v41-pro)
      echo pro
      ;;
    *)
      echo flash
      ;;
  esac
}

normalize_deepseek_thinking() {
  local thinking="${1:l}"
  case "$thinking" in
    disabled|off|none) echo "disabled" ;;
    *) echo "enabled" ;;
  esac
}

if [[ -f "$SCRIPT_DIR/.env.deepseek" ]]; then
  source "$SCRIPT_DIR/.env.deepseek"
elif [[ -f "$SCRIPT_DIR/../fexor-code-main/.env.deepseek" ]]; then
  source "$SCRIPT_DIR/../fexor-code-main/.env.deepseek"
fi
if [[ -z "${ANTHROPIC_AUTH_TOKEN:-}" && -z "${DEEPSEEK_API_KEY:-}" ]]; then
  _ds_keyfile="${DEEPSEEK_API_KEY_FILE:-$HOME/.config/fexor-code/deepseek_api_key}"
  if [[ -f "$_ds_keyfile" && ! -L "$_ds_keyfile" ]]; then
    _ds_mode="$(file_mode "$_ds_keyfile")"
    if [[ "$_ds_mode" == "600" ]]; then
      ANTHROPIC_AUTH_TOKEN="$(head -n1 "$_ds_keyfile" | tr -d '[:space:]')"
    fi
  fi
fi
if [[ -z "${ANTHROPIC_AUTH_TOKEN:-}" && -n "${DEEPSEEK_API_KEY:-}" ]]; then
  ANTHROPIC_AUTH_TOKEN="$DEEPSEEK_API_KEY"
fi
export ANTHROPIC_AUTH_TOKEN
unset ANTHROPIC_API_KEY

# The deepseek models occasionally return a DSML tool call as plain text.
# The proxy below repairs that into a real tool_use block (and re-emits SSE).
# Set DEEPSEEK_USE_PROXY=0 to talk to the upstream directly.
UPSTREAM_BASE="${DEEPSEEK_BASE_URL:-https://api.deepseek.com/anthropic}"
PROXY_PORT="${DEEPSEEK_PROXY_PORT:-8789}"
PROXY_URL="http://127.0.0.1:${PROXY_PORT}"
USE_PROXY="${DEEPSEEK_USE_PROXY:-1}"
if [[ "$USE_PROXY" == "1" ]]; then
  if [[ ! -f "$SCRIPT_DIR/refuseless-anthropic-proxy.py" ]]; then
    print -r -- "[launch-deepseek] ERROR: $SCRIPT_DIR/refuseless-anthropic-proxy.py is missing." >&2
    exit 1
  fi
  mkdir -p "$CLAUDE_CONFIG_DIR"
  if ! curl -fsS --max-time 1 "$PROXY_URL/health" >/dev/null 2>&1; then
    nohup python3 -c 'import os, sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' \
      python3 "$SCRIPT_DIR/refuseless-anthropic-proxy.py" \
      --port "$PROXY_PORT" \
      --upstream "$UPSTREAM_BASE" \
      --key-file "$HOME/.config/fexor-code/deepseek_api_key" \
      --log "$CLAUDE_CONFIG_DIR/dsml-proxy.log" \
      >"$CLAUDE_CONFIG_DIR/dsml-proxy.out" 2>&1 </dev/null &
    for _i in {1..50}; do
      curl -fsS --max-time 1 "$PROXY_URL/health" >/dev/null 2>&1 && break
      sleep 0.1
    done
    if ! curl -fsS --max-time 1 "$PROXY_URL/health" >/dev/null 2>&1; then
      print -r -- "[launch-deepseek] ERROR: DSML repair proxy failed to start; see $CLAUDE_CONFIG_DIR/dsml-proxy.out" >&2
      exit 1
    fi
  fi
  export ANTHROPIC_BASE_URL="$PROXY_URL"
  # WebSearch finds DeepSeek's Search API from the base URL; behind the proxy
  # that is 127.0.0.1, so it fell back to Anthropic's server-side search tool,
  # which DeepSeek does not run. Point search at the real host explicitly.
  export DEEPSEEK_SEARCH_BASE_URL="${DEEPSEEK_SEARCH_BASE_URL:-${UPSTREAM_BASE%/anthropic}}"
else
  export ANTHROPIC_BASE_URL="$UPSTREAM_BASE"
fi

FAMILY="$(selected_family "$@")"
if [[ "$FAMILY" == pro ]]; then
  SELECTED_MAIN="$DEEPSEEK_PRO_MAIN"
  SELECTED_NAME="$DEEPSEEK_PRO_NAME"
else
  SELECTED_MAIN="$DEEPSEEK_FLASH_MAIN"
  SELECTED_NAME="$DEEPSEEK_FLASH_NAME"
fi
DEFAULT_THINKING="$(normalize_deepseek_thinking "${DEEPSEEK_THINKING:-enabled}")"
case "${DEEPSEEK_EFFORT:l}" in
  high|medium|low) DEFAULT_EFFORT="${DEEPSEEK_EFFORT:l}" ;;
  *) DEFAULT_EFFORT="max" ;;
esac

export ANTHROPIC_MODEL="$SELECTED_MAIN"
# DeepSeek's documented Claude Code mapping points the Opus tier at Flash.
# Pinning it to Pro billed Flash-quality output at V4 Pro rates (and since
# 2026-09-14 deepseek-v4-pro requests route to V4.1-Flash 1017 anyway). Pro stays
# reachable via --model pro / DEEPSEEK_VARIANT=pro and the /model picker.
export ANTHROPIC_DEFAULT_OPUS_MODEL="$SELECTED_MAIN"
export ANTHROPIC_DEFAULT_SONNET_MODEL="$SELECTED_MAIN"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="$DEEPSEEK_FLASH_BARE"
export ANTHROPIC_DEFAULT_OPUS_MODEL_NAME="$SELECTED_NAME"
export ANTHROPIC_DEFAULT_SONNET_MODEL_NAME="$SELECTED_NAME"
export ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME="$DEEPSEEK_FLASH_NAME"
export ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION="$SELECTED_NAME via official API - 1M context, max effort"
export ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION="$SELECTED_NAME via official API - 1M context, max effort"
export ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION="$DEEPSEEK_FLASH_NAME via official API - 1M context, max effort"
export CLAUDE_CODE_SUBAGENT_MODEL="${DEEPSEEK_SUBAGENT_MODEL:-$DEEPSEEK_FLASH_BARE}"

export ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING=1
# Thinking is emitted ahead of any text (interleaving is disabled), so a tight
# output cap starves the answer into a thinking-only turn. Keep headroom high.
export MAX_THINKING_TOKENS=32000
export CLAUDE_CODE_MAX_OUTPUT_TOKENS="${CLAUDE_CODE_MAX_OUTPUT_TOKENS:-64000}"

export CLAUDE_CODE_MAX_CONTEXT_TOKENS="${CLAUDE_CODE_MAX_CONTEXT_TOKENS:-1048576}"
export CLAUDE_CODE_AUTO_COMPACT_WINDOW="${CLAUDE_CODE_AUTO_COMPACT_WINDOW:-786432}"
export CLAUDE_CODE_MAX_OUTPUT_TOKENS="${CLAUDE_CODE_MAX_OUTPUT_TOKENS:-${DEEPSEEK_MAX_OUTPUT_TOKENS:-64000}}"
export API_TIMEOUT_MS="${API_TIMEOUT_MS:-3000000}"
export CLAUDE_CODE_AUTO_MODE_SERVER="${CLAUDE_CODE_AUTO_MODE_SERVER:-0}"
export CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1
export DISABLE_INTERLEAVED_THINKING=1
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
export CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK=1

python3 - "$CLAUDE_CONFIG_DIR" "$DEEPSEEK_FLASH_MAIN" "$DEEPSEEK_FLASH_NAME" "$DEEPSEEK_PRO_MAIN" "$DEEPSEEK_PRO_NAME" <<'PY' 2>/dev/null || true
import json, pathlib, sys
base = pathlib.Path(sys.argv[1]); base.mkdir(parents=True, exist_ok=True)
flash, flash_name, pro, pro_name = sys.argv[2:6]
options = [
    {
        "value": flash,
        "label": flash_name,
        "description": f"{flash_name} via official API - 1M context, max effort",
        "descriptionForModel": f"{flash_name} via official API - 1M context, max effort",
    },
    {
        "value": pro,
        "label": pro_name,
        "description": f"{pro_name} via official API - 1M context, max effort",
        "descriptionForModel": f"{pro_name} via official API - 1M context, max effort",
    },
]
cj = base / ".claude.json"
try:
    d = json.loads(cj.read_text())
except Exception:
    d = {}
d["additionalModelOptionsCache"] = options
cj.write_text(json.dumps(d, indent=2))
sj = base / "settings.json"
try:
    s = json.loads(sj.read_text())
except Exception:
    s = {}
s["availableModels"] = [flash, pro]
sj.write_text(json.dumps(s, indent=2))
PY

forwarded_args=()
i=1
while (( i <= $# )); do
  arg="${@[$i]}"
  if [[ "$arg" == "--model="* ]]; then
    forwarded_args+=("--model=$SELECTED_MAIN")
  elif [[ "$arg" == "--model" && $i -lt $# ]]; then
    forwarded_args+=(--model "$SELECTED_MAIN")
    (( i++ ))
  else
    forwarded_args+=("$arg")
  fi
  (( i++ ))
done

args=()
if ! has_arg "--model" "$@"; then
  args+=(--model "$SELECTED_MAIN")
fi
# The env value outranks --effort inside the CLI, so an explicit --effort has to
# set it too or it is silently ignored.
i=1
while (( i <= $# )); do
  arg="${@[$i]}"
  if [[ "$arg" == "--effort="* ]]; then
    CLAUDE_CODE_EFFORT_LEVEL="${arg#--effort=}"
  elif [[ "$arg" == "--effort" && $i -lt $# ]]; then
    CLAUDE_CODE_EFFORT_LEVEL="${@[$((i + 1))]}"
  fi
  (( i++ ))
done
export CLAUDE_CODE_EFFORT_LEVEL="${CLAUDE_CODE_EFFORT_LEVEL:-$DEFAULT_EFFORT}"
if ! has_arg "--effort" "$@"; then
  args+=(--effort "$CLAUDE_CODE_EFFORT_LEVEL")
fi
if ! has_arg "--thinking" "$@"; then
  args+=(--thinking "$DEFAULT_THINKING")
fi
# shellcheck disable=SC1091
source "$SCRIPT_DIR/scripts/fexor-append-autonomy.inc.sh"
fexor_maybe_append_autonomy "$@"

print -r -- "[launch-deepseek] model=$SELECTED_MAIN  effort=${CLAUDE_CODE_EFFORT_LEVEL}  thinking=${DEFAULT_THINKING}  compact=${CLAUDE_CODE_AUTO_COMPACT_WINDOW}  out=${CLAUDE_CODE_MAX_OUTPUT_TOKENS}  config=${CLAUDE_CONFIG_DIR}"

# shellcheck disable=SC1091
source "$SCRIPT_DIR/scripts/fexor-launcher-env.inc.sh"

resolve_fexor_bin() {
  if [[ -x "$SCRIPT_DIR/cli-dev" ]]; then
    print -r -- "$SCRIPT_DIR/cli-dev"
  elif command -v claude >/dev/null 2>&1; then
    print -r -- "$(command -v claude)"
  else
    print -r -- "[launch-deepseek] ERROR: no $SCRIPT_DIR/cli-dev and no claude on PATH." >&2
    print -r -- "  Rebuild with: bun run build:dev:full" >&2
    exit 1
  fi
}
FEXOR_BIN="$(resolve_fexor_bin)"
print -r -- "[launch-deepseek] bin=$FEXOR_BIN  $($FEXOR_BIN --version 2>/dev/null | head -1)"

exec "$FEXOR_BIN" "${args[@]}" "${forwarded_args[@]}"
