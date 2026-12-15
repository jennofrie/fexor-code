#!/bin/zsh
# Fexor Code launcher for Refuseless abliterated models.
#
# Native Anthropic Messages. Base URL is the host; Fexor adds /v1/messages.
# https://docs.refuseless.com/api/messages.md
#
# Models (live catalog, 2026-11-15, GET /v1/models):
#   deepseek-v4.1-flash-abliterated-fast
#       DeepSeek V4.1 Flash 1017 Abliterated Fast · 1,048,576 ctx · 128K out · vision
#       reasoning off|low|high|max (catalog default low)
#       $0.12 in / $0.45 out / $0.025 cache per 1M · ~200 tok/s
#   deepseek-v4.1-flash-abliterated
#       Same weights, standard tier · $0.12 in / $0.45 out / $0.019 cache per 1M · ~80 tok/s
#   glm-5.3-flash-abliterated
#       GLM 5.3 Flash Abliterated · NVFP4 · 1,048,576 ctx · 128K out · vision
#       reasoning low|high|max (no off; catalog default low)
#       list $0.12 in / $0.50 out / $0.025 cache per 1M
#   kimi-k3.1-pro-abliterated
#       Kimi K3.1 Pro Abliterated · 1,048,576 ctx · vision
#       reasoning low|high|max (catalog default low; this launcher always sends high)
#       live catalog 2026-11-21: $1.50 in / $3 out / $0.15 cache per 1M (discounted)
#
# Slot map:
#   default / fable / haiku / subagents  deepseek-v4.1-flash-abliterated-fast
#   opus / sonnet                        glm-5.3-flash-abliterated
#   --model standard                     deepseek-v4.1-flash-abliterated
#   --model kimi                         kimi-k3.1-pro-abliterated (also opus/sonnet)
#
# Kimi follows Moonshot's Claude Code setup for K3.1 Pro: effort high, 1048576
# context, thinking on, no temperature/top_p, and thinking kept in history.
# Its compact window is 524288 instead (compacts near 491K), which leaves room
# for the 131072 output cap. https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html
#
# Effort default is high (Kimi: always high). Each effort has its own prompt cache, so
# choose it at launch. It stays in the process and is not written to settings,
# so terminals running different efforts do not change each other.
#   ./launch-refuseless.sh
#   ./launch-refuseless.sh --effort max
#   REFUSELESS_EFFORT=max ./launch-refuseless.sh
#   ./launch-refuseless.sh --model glm
#   ./launch-refuseless.sh --model kimi
#
# output_config.effort wins. high and max are sent as themselves.
# MAX_THINKING_TOKENS is 16000 at high (gateway band high) and 31999 at max
# (gateway band max, budget_tokens >= 24000). Adaptive thinking is off so
# the catalog default of low cannot replace the harness level.
#
# The API key stays in ~/.config/fexor-code/refuseless_api_key (mode 600).
# Config is isolated in ~/.fexor-code-refuseless.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
export CLAUDE_CONFIG_DIR="${FEXOR_REFUSELESS_CONFIG_DIR:-$HOME/.fexor-code-refuseless}"
CREDENTIAL_FILE="${REFUSELESS_API_KEY_FILE:-$HOME/.config/fexor-code/refuseless_api_key}"

# Direct upstream, or the local DSML-repair proxy in front of it.
UPSTREAM_BASE="${REFUSELESS_BASE_URL:-https://api.refuseless.com}"
PROXY_PORT="${REFUSELESS_PROXY_PORT:-8788}"
PROXY_URL="http://127.0.0.1:${PROXY_PORT}"
USE_PROXY="${REFUSELESS_USE_PROXY:-1}"

DEEPSEEK_FAST_MODEL="deepseek-v4.1-flash-abliterated-fast"
DEEPSEEK_STANDARD_MODEL="deepseek-v4.1-flash-abliterated"
DEEPSEEK_MODEL="$DEEPSEEK_FAST_MODEL"
GLM_MODEL="glm-5.3-flash-abliterated"
KIMI_MODEL="kimi-k3.1-pro-abliterated"
MAIN_MODEL="$DEEPSEEK_MODEL"
OPUS_MODEL="$GLM_MODEL"
EFFORT="${REFUSELESS_EFFORT:-high}"

unset CLAUDE_CODE_USE_OPENAI
unset CLAUDE_CODE_USE_BEDROCK
unset CLAUDE_CODE_USE_VERTEX
unset CLAUDE_CODE_USE_FOUNDRY
unset CLAUDE_CODE_USE_NVIDIA
unset CLAUDE_CODE_USE_SAKANA_FUGU
unset ANTHROPIC_API_KEY
unset ANTHROPIC_AUTH_TOKEN
unset ANTHROPIC_BASE_URL
unset ANTHROPIC_CUSTOM_HEADERS
unset CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR
unset CLAUDE_CODE_OAUTH_TOKEN
unset CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR
unset CLAUDE_CODE_OAUTH_REFRESH_TOKEN
unset ANTHROPIC_MODEL
unset ANTHROPIC_DEFAULT_OPUS_MODEL
unset ANTHROPIC_DEFAULT_SONNET_MODEL
unset ANTHROPIC_DEFAULT_HAIKU_MODEL
unset ANTHROPIC_DEFAULT_FABLE_MODEL
unset CLAUDE_CODE_EFFORT_LEVEL
unset CLAUDE_CODE_MAX_CONTEXT_TOKENS
unset CLAUDE_CODE_AUTO_COMPACT_WINDOW
unset CLAUDE_CODE_MAX_OUTPUT_TOKENS
unset CLAUDE_CODE_SUBAGENT_MODEL
unset CLAUDE_CODE_AUTO_MODE_SERVER
unset API_TIMEOUT_MS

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

normalize_model() {
  case "${1:l}" in
    deepseek|flash|fast|deepseek-v4.1-flash-abliterated-fast) print -r -- "$DEEPSEEK_FAST_MODEL" ;;
    standard|deepseek-v4.1-flash-abliterated) print -r -- "$DEEPSEEK_STANDARD_MODEL" ;;
    glm|glm-flash|glm-5.3-flash-abliterated) print -r -- "$GLM_MODEL" ;;
    kimi|k3|k3.1|kimi-k3.1-pro|kimi-k3.1-pro-abliterated) print -r -- "$KIMI_MODEL" ;;
    *)
      print -r -- "[launch-refuseless] ERROR: unknown model '$1'." >&2
      exit 1
      ;;
  esac
}

filtered=()
i=1
while (( i <= $# )); do
  arg="${@[$i]}"
  if [[ "$arg" == "--effort" && $i -lt $# ]]; then
    EFFORT="${@[$((i + 1))]}"
    i=$((i + 2))
    continue
  elif [[ "$arg" == "--effort="* ]]; then
    EFFORT="${arg#--effort=}"
    i=$((i + 1))
    continue
  elif [[ "$arg" == "--model" && $i -lt $# ]]; then
    MAIN_MODEL="$(normalize_model "${@[$((i + 1))]}")"
    i=$((i + 2))
    continue
  elif [[ "$arg" == "--model="* ]]; then
    MAIN_MODEL="$(normalize_model "${arg#--model=}")"
    i=$((i + 1))
    continue
  fi
  filtered+=("$arg")
  i=$((i + 1))
done

COMPACT_WINDOW=786432
if [[ "$MAIN_MODEL" == "$KIMI_MODEL" ]]; then
  OPUS_MODEL="$KIMI_MODEL"
  COMPACT_WINDOW=524288
fi

case "${EFFORT:l}" in
  high|max) EFFORT="${EFFORT:l}" ;;
  *)
    print -r -- "[launch-refuseless] ERROR: effort must be high or max (got ${EFFORT})." >&2
    exit 1
    ;;
esac
if [[ "$MAIN_MODEL" == "$KIMI_MODEL" && "$EFFORT" != "high" ]]; then
  print -r -- "[launch-refuseless] Kimi K3.1 Pro runs at effort high (was ${EFFORT})." >&2
  EFFORT="high"
fi

if [[ -n "${REFUSELESS_API_KEY:-}" ]]; then
  ANTHROPIC_AUTH_TOKEN="$REFUSELESS_API_KEY"
elif [[ -f "$CREDENTIAL_FILE" && ! -L "$CREDENTIAL_FILE" ]]; then
  _mode="$(file_mode "$CREDENTIAL_FILE")"
  if [[ "$_mode" != "600" ]]; then
    print -r -- "[launch-refuseless] ERROR: $CREDENTIAL_FILE must be mode 600 (is ${_mode:-unknown})." >&2
    exit 1
  fi
  ANTHROPIC_AUTH_TOKEN="$(tr -d '[:space:]' <"$CREDENTIAL_FILE")"
else
  print -r -- "[launch-refuseless] ERROR: Refuseless API key not found." >&2
  print -r -- "  Store it with: install -m 600 /dev/stdin \"$CREDENTIAL_FILE\"" >&2
  exit 1
fi
if [[ -z "${ANTHROPIC_AUTH_TOKEN:-}" ]]; then
  print -r -- "[launch-refuseless] ERROR: empty API key." >&2
  exit 1
fi
export ANTHROPIC_AUTH_TOKEN
unset REFUSELESS_API_KEY
unset ANTHROPIC_API_KEY

# The abliterated models occasionally return a DSML tool call as plain text.
# The proxy below repairs that into a real tool_use block (and re-emits SSE).
# Set REFUSELESS_USE_PROXY=0 to talk to the upstream directly.
if [[ "$USE_PROXY" == "1" ]]; then
  if [[ ! -f "$SCRIPT_DIR/refuseless-anthropic-proxy.py" ]]; then
    print -r -- "[launch-refuseless] ERROR: $SCRIPT_DIR/refuseless-anthropic-proxy.py is missing." >&2
    exit 1
  fi
  mkdir -p "$CLAUDE_CONFIG_DIR"
  if ! curl -fsS --max-time 1 "$PROXY_URL/health" >/dev/null 2>&1; then
    nohup python3 -c 'import os, sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' \
      python3 "$SCRIPT_DIR/refuseless-anthropic-proxy.py" \
      --port "$PROXY_PORT" \
      --upstream "$UPSTREAM_BASE" \
      --key-file "$CREDENTIAL_FILE" \
      --log "$CLAUDE_CONFIG_DIR/dsml-proxy.log" \
      >"$CLAUDE_CONFIG_DIR/dsml-proxy.out" 2>&1 </dev/null &
    for _i in {1..50}; do
      curl -fsS --max-time 1 "$PROXY_URL/health" >/dev/null 2>&1 && break
      sleep 0.1
    done
    if ! curl -fsS --max-time 1 "$PROXY_URL/health" >/dev/null 2>&1; then
      print -r -- "[launch-refuseless] ERROR: DSML repair proxy failed to start; see $CLAUDE_CONFIG_DIR/dsml-proxy.out" >&2
      exit 1
    fi
  fi
  export ANTHROPIC_BASE_URL="$PROXY_URL"
else
  export ANTHROPIC_BASE_URL="$UPSTREAM_BASE"
fi
export ANTHROPIC_MODEL="$MAIN_MODEL"
export ANTHROPIC_DEFAULT_FABLE_MODEL="$DEEPSEEK_MODEL"
export ANTHROPIC_DEFAULT_OPUS_MODEL="$OPUS_MODEL"
export ANTHROPIC_DEFAULT_SONNET_MODEL="$OPUS_MODEL"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="$DEEPSEEK_MODEL"
export ANTHROPIC_DEFAULT_FABLE_MODEL_NAME="DeepSeek V4.1 Flash 1017 Abliterated Fast"
if [[ "$OPUS_MODEL" == "$KIMI_MODEL" ]]; then
  export ANTHROPIC_DEFAULT_OPUS_MODEL_NAME="Kimi K3.1 Pro Abliterated"
  export ANTHROPIC_DEFAULT_SONNET_MODEL_NAME="Kimi K3.1 Pro Abliterated"
  export ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION="Kimi K3.1 Pro Abliterated · vision · 1M · \$1.50 in / \$3 out · \$0.15 cache"
  export ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION="Kimi K3.1 Pro Abliterated · vision · 1M · \$1.50 in / \$3 out · \$0.15 cache"
else
  export ANTHROPIC_DEFAULT_OPUS_MODEL_NAME="GLM 5.3 Flash Abliterated"
  export ANTHROPIC_DEFAULT_SONNET_MODEL_NAME="GLM 5.3 Flash Abliterated"
  export ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION="Opus/Sonnet · NVFP4 · vision · 1M · 128K out · \$0.12 in / \$0.50 out"
  export ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION="Opus/Sonnet · NVFP4 · vision · 1M · 128K out · \$0.12 in / \$0.50 out"
fi
export ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME="DeepSeek V4.1 Flash 1017 Abliterated Fast"
export ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION="Default · Fast · 1M · 128K out · vision · \$0.12 in / \$0.45 out · \$0.025 cache"
export ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION="Haiku/subagents · Fast · 1M · 128K out · vision · \$0.12 in / \$0.45 out · \$0.025 cache"
export ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export CLAUDE_CODE_SUBAGENT_MODEL="$DEEPSEEK_MODEL"
export CLAUDE_CODE_EFFORT_LEVEL="$EFFORT"
export CLAUDE_CODE_MAX_CONTEXT_TOKENS=1048576
export CLAUDE_CODE_AUTO_COMPACT_WINDOW="$COMPACT_WINDOW"
export CLAUDE_CODE_MAX_OUTPUT_TOKENS="${REFUSELESS_MAX_OUTPUT_TOKENS:-131072}"
export CLAUDE_CODE_AUTO_MODE_SERVER=0
export CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING=1
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
export CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1
export CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK=1
export DISABLE_INTERLEAVED_THINKING=1
if [[ "$EFFORT" == "max" ]]; then
  export MAX_THINKING_TOKENS=31999
else
  export MAX_THINKING_TOKENS=16000
fi
export API_TIMEOUT_MS="${API_TIMEOUT_MS:-3000000}"

mkdir -p "$CLAUDE_CONFIG_DIR"
python3 - "$CLAUDE_CONFIG_DIR" "$DEEPSEEK_MODEL" "$DEEPSEEK_STANDARD_MODEL" "$GLM_MODEL" "$KIMI_MODEL" "$MAIN_MODEL" "$ANTHROPIC_BASE_URL" <<'PY'
import json, os, pathlib, sys
base = pathlib.Path(sys.argv[1])
base.mkdir(parents=True, exist_ok=True)
deepseek, standard, glm, kimi, main, base_url = sys.argv[2:8]

def atomic_write_json(path, data):
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        with tmp.open("w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    finally:
        try:
            tmp.unlink()
        except FileNotFoundError:
            pass

options = [
    {
        "value": deepseek,
        "label": "DeepSeek V4.1 Flash 1017 Abliterated Fast",
        "description": "Default · Fast · 1M · 128K out · vision · $0.12 in / $0.45 out · $0.025 cache · ~200 tok/s",
        "descriptionForModel": "Default DeepSeek V4.1 Flash 1017 Abliterated Fast · 1M context",
    },
    {
        "value": standard,
        "label": "DeepSeek V4.1 Flash 1017 Abliterated",
        "description": "Standard tier · 1M · 128K out · vision · $0.12 in / $0.45 out · $0.019 cache · ~80 tok/s",
        "descriptionForModel": "DeepSeek V4.1 Flash 1017 Abliterated standard tier · 1M context",
    },
    {
        "value": glm,
        "label": "GLM 5.3 Flash Abliterated",
        "description": "Opus/Sonnet · NVFP4 · vision · 1M · 128K out · $0.12 in / $0.50 out",
        "descriptionForModel": "GLM 5.3 Flash Abliterated · vision · 1M context",
    },
    {
        "value": kimi,
        "label": "Kimi K3.1 Pro Abliterated",
        "description": "1M · vision · effort high · $1.50 in / $3 out · $0.15 cache",
        "descriptionForModel": "Kimi K3.1 Pro Abliterated · vision · 1M context",
    },
]
cj = base / ".claude.json"
try:
    d = json.loads(cj.read_text())
except Exception:
    d = {}
d["additionalModelOptionsCache"] = options
atomic_write_json(cj, d)

sj = base / "settings.json"
try:
    s = json.loads(sj.read_text())
except Exception:
    s = {}
s["availableModels"] = [deepseek, standard, glm, kimi]
s["model"] = main
env = s.setdefault("env", {})
if isinstance(env, dict):
    # Running sessions hot-reload this env. Effort and model are per session,
    # so they stay in the process; drop what older launchers wrote here.
    env.pop("CLAUDE_CODE_EFFORT_LEVEL", None)
    env.pop("ANTHROPIC_MODEL", None)
    env["ANTHROPIC_BASE_URL"] = base_url
atomic_write_json(sj, s)
PY

args=("${filtered[@]}")
if ! has_arg "--model" "${args[@]+"${args[@]}"}"; then
  args+=(--model "$MAIN_MODEL")
fi
if ! has_arg "--effort" "${args[@]+"${args[@]}"}"; then
  args+=(--effort "$EFFORT")
fi
if ! has_arg "--thinking" "${args[@]+"${args[@]}"}"; then
  args+=(--thinking enabled)
fi

# shellcheck disable=SC1091
source "$SCRIPT_DIR/scripts/fexor-append-autonomy.inc.sh"
fexor_maybe_append_autonomy "${args[@]}"

# shellcheck disable=SC1091
source "$SCRIPT_DIR/scripts/fexor-launcher-env.inc.sh"

resolve_fexor_bin() {
  if [[ -x "$SCRIPT_DIR/cli-dev" ]]; then
    print -r -- "$SCRIPT_DIR/cli-dev"
  elif command -v claude >/dev/null 2>&1; then
    print -r -- "$(command -v claude)"
  else
    print -r -- "[launch-refuseless] ERROR: no $SCRIPT_DIR/cli-dev and no claude on PATH." >&2
    exit 1
  fi
}

print -r -- "[launch-refuseless] model=$MAIN_MODEL effort=$EFFORT thinking=enabled compact=$COMPACT_WINDOW out=$CLAUDE_CODE_MAX_OUTPUT_TOKENS config=$CLAUDE_CONFIG_DIR base=$ANTHROPIC_BASE_URL" >&2

FEXOR_BIN="$(resolve_fexor_bin)"
exec "$FEXOR_BIN" "${args[@]}"
