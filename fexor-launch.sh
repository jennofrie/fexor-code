#!/bin/zsh
# Fexor Code launcher: one script, DeepSeek V4.1 Flash (vision) only.
#
# Profiles (each has its own config dir, key, proxy port and limits):
#
#   deepseek    (default) DeepSeek official API, model id deepseek-flash,
#               served by DeepSeek-V4.1-Flash-1214 since 2026-12-14 (same id
#               and price as 1017; DeepSeek swapped the model behind it).
#   refuseless  Refuseless deepseek-v4.1-flash-abliterated-fast (fast tier,
#               default since 2026-12-16). Refuseless's site lists the fast
#               tier as the 1214 build; its API catalog does not name the build.
#
# Both are vision models. Every slot (main, opus, sonnet, haiku, fable,
# subagents) is pinned to the profile's model. On DeepSeek an unpinned
# claude-opus* name would be served by deepseek-v4-pro, which has no vision.
#
# Usage (the `fexor-code` / `free-code` commands link here):
#   fexor-code                         # deepseek, effort max
#   fexor-code refuseless              # abliterated, effort high
#   fexor-code refuseless --effort max
#   fexor-code deepseek --continue
#   fexor-code --profile refuseless -p "explain this repo"
#   FEXOR_PROFILE=refuseless fexor-code
#   FEXOR_CODING_HARNESS=1 fexor-code  # opt-in coding harness (docs/VERIFICATION_CONTRACT.md)
#
# Prompt cache (no re-billing). Both providers cache by exact prompt prefix:
#   - scripts/fexor-launcher-env.inc.sh sets CLAUDE_CODE_ATTRIBUTION_HEADER=0.
#   - Effort and model stay in this process; settings.json never gets them,
#     so a second launch cannot change a running session.
#   - The DSML-repair proxy (refuseless-anthropic-proxy.py) appends a fixed
#     note to the system prompt and sends each request upstream once.
#   - Config dirs and proxy ports are unchanged, so --continue finds old chats.
#
# Docs:
#   https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code
#   https://api-docs.deepseek.com/updates          (1214, 2026-12-14)
#   https://api-docs.deepseek.com/guides/anthropic_api
#   https://docs.refuseless.com/api/messages.md

emulate -L zsh
setopt pipe_fail no_unset

# Resolve symlinks (~/.local/bin/fexor-code → this file).
SCRIPT_PATH="$0"
while [[ -L "$SCRIPT_PATH" ]]; do
  LINK_TARGET="$(readlink "$SCRIPT_PATH")"
  if [[ "$LINK_TARGET" == /* ]]; then
    SCRIPT_PATH="$LINK_TARGET"
  else
    SCRIPT_PATH="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)/$LINK_TARGET"
  fi
done
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"

die() { print -r -- "[fexor-launch] ERROR: $*" >&2; exit 1; }

# proot (Kali on Android) brings /tmp up as 0777 without the sticky bit, and
# the CLI then disables cross-session messaging. Restore 1777 if needed.
if [[ -d /tmp && ! -k /tmp && -w /tmp ]]; then chmod 1777 /tmp 2>/dev/null || true; fi
# Root hosts (Kali under proot runs everything as root): the CLI refuses
# --dangerously-skip-permissions / bypassPermissions as root unless IS_SANDBOX=1.
# Only set it for root, and never override an explicit value.
if (( EUID == 0 )) && [[ -z "${IS_SANDBOX:-}" ]]; then export IS_SANDBOX=1; fi

has_arg() {
  local needle="$1"
  shift
  local arg
  for arg in "$@"; do
    [[ "$arg" == "$needle" || "$arg" == "$needle="* ]] && return 0
  done
  return 1
}

file_mode() {
  if [[ "$(uname -s)" == "Darwin" ]]; then
    stat -f '%OLp' "$1" 2>/dev/null || true
  else
    stat -c '%a' "$1" 2>/dev/null || true
  fi
}

# KEY=VALUE from a .env file, read without executing it.
env_file_value() {
  local file="$1" key="$2" line value
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line##[[:space:]]#}"
    [[ "$line" == "export "* ]] && line="${line#export }"
    if [[ "$line" == "$key="* ]]; then
      value="${line#*=}"
      value="${value##[[:space:]]#}"
      value="${value%%[[:space:]]#}"
      value="${value%\"}"; value="${value#\"}"
      value="${value%\'}"; value="${value#\'}"
      print -rn -- "$value"
      return 0
    fi
  done <"$file"
}

# Key from a mode-600 regular file, else empty.
key_from_file() {
  local file="$1"
  [[ -f "$file" && ! -L "$file" ]] || return 0
  if [[ "$(file_mode "$file")" != "600" ]]; then
    die "$file must be mode 600 (is $(file_mode "$file"))."
  fi
  head -n1 "$file" | tr -d '[:space:]'
}

# ---------------------------------------------------------------- args ------
PROFILE="${FEXOR_PROFILE:-deepseek}"
EFFORT=""
passthrough=()
i=1
while (( i <= $# )); do
  arg="${@[$i]}"
  case "$arg" in
    --profile) (( i < $# )) || die "--profile needs deepseek or refuseless."
               PROFILE="${@[$((i + 1))]}"; (( i += 2 )); continue ;;
    --profile=*) PROFILE="${arg#--profile=}"; (( i++ )); continue ;;
    --effort) (( i < $# )) || die "--effort needs a level."
              EFFORT="${@[$((i + 1))]}"; (( i += 2 )); continue ;;
    --effort=*) EFFORT="${arg#--effort=}"; (( i++ )); continue ;;
    --model|--model=*)
      die "--model is fixed per profile. Use: fexor-code [deepseek|refuseless]" ;;
  esac
  # A leading profile name selects the profile.
  if (( i == 1 )); then
    case "${arg:l}" in
      deepseek|ds|flash|vision|1214|refuseless|rl|abliterated)
        PROFILE="$arg"; (( i++ )); continue ;;
    esac
  fi
  passthrough+=("$arg")
  (( i++ ))
done

case "${PROFILE:l}" in
  deepseek|ds|flash|vision|1214) PROFILE=deepseek ;;
  refuseless|rl|abliterated) PROFILE=refuseless ;;
  *) die "unknown profile '$PROFILE' (deepseek | refuseless)." ;;
esac

# Explicit opt-in key variables, captured before the env is cleaned.
DEEPSEEK_KEY_ENV="${DEEPSEEK_API_KEY:-}"
REFUSELESS_KEY_ENV="${REFUSELESS_API_KEY:-}"

# ---------------------------------------------------------------- env -------
# Nothing from another provider, an outer Claude session or a previous
# profile may leak in.
unset CLAUDE_CODE_USE_OPENAI CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX \
      CLAUDE_CODE_USE_FOUNDRY CLAUDE_CODE_USE_NVIDIA CLAUDE_CODE_USE_GROK \
      CLAUDE_CODE_USE_SAKANA_FUGU \
      ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL \
      ANTHROPIC_CUSTOM_HEADERS ANTHROPIC_SMALL_FAST_MODEL \
      CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR CLAUDE_CODE_OAUTH_TOKEN \
      CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR CLAUDE_CODE_OAUTH_REFRESH_TOKEN \
      ANTHROPIC_MODEL ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL \
      ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_DEFAULT_FABLE_MODEL \
      CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_EFFORT_LEVEL \
      CLAUDE_CODE_MAX_CONTEXT_TOKENS CLAUDE_CODE_AUTO_COMPACT_WINDOW \
      CLAUDE_CODE_MAX_OUTPUT_TOKENS CLAUDE_CODE_AUTO_MODE_SERVER \
      CLAUDE_CODE_DISABLE_1M_CONTEXT MAX_THINKING_TOKENS API_TIMEOUT_MS \
      CLAUDE_CONFIG_DIR DEEPSEEK_API_KEY REFUSELESS_API_KEY FEXOR_PROVIDER \
      CLAUDE_CODE_CHILD_SESSION CLAUDECODE CLAUDE_CODE_ENTRYPOINT \
      CLAUDE_CODE_SESSION_ID CLAUDE_PID CLAUDE_CODE_SESSION_ATTENDED \
      CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN \
      CLAUDE_CODE_EXECPATH AI_AGENT 2>/dev/null
for _v in OPUS SONNET HAIKU FABLE; do
  unset "ANTHROPIC_DEFAULT_${_v}_MODEL_NAME" "ANTHROPIC_DEFAULT_${_v}_MODEL_DESCRIPTION" \
        "ANTHROPIC_DEFAULT_${_v}_MODEL_SUPPORTED_CAPABILITIES" 2>/dev/null
done

# ------------------------------------------------------------ profiles ------
if [[ "$PROFILE" == deepseek ]]; then
  export CLAUDE_CONFIG_DIR="${FEXOR_DEEPSEEK_CONFIG_DIR:-$HOME/.fexor-code}"
  MODEL_MAIN="deepseek-flash[1m]"     # [1m] = 1M window; stripped on the wire
  MODEL_BARE="deepseek-flash"
  MODEL_NAME="DeepSeek-V4.1-Flash 1214"
  MODEL_DESC="DeepSeek-V4.1-Flash 1214 via official API - vision, 1M context"
  UPSTREAM_BASE="${DEEPSEEK_BASE_URL:-https://api.deepseek.com/anthropic}"
  PROXY_PORT="${DEEPSEEK_PROXY_PORT:-8789}"
  USE_PROXY="${DEEPSEEK_USE_PROXY:-1}"
  KEY_FILE="${DEEPSEEK_API_KEY_FILE:-$HOME/.config/fexor-code/deepseek_api_key}"
  EFFORT="${EFFORT:-${DEEPSEEK_EFFORT:-max}}"
  EFFORTS=(low medium high max)
  THINKING="enabled"
  case "${DEEPSEEK_THINKING:-enabled}" in disabled|off|none) THINKING="disabled" ;; esac
  OUTPUT_TOKENS="${DEEPSEEK_MAX_OUTPUT_TOKENS:-64000}"   # up to 384000

  TOKEN="$DEEPSEEK_KEY_ENV"
  for _f in "$SCRIPT_DIR/.env.deepseek" "$SCRIPT_DIR/../fexor-code-main/.env.deepseek" "$SCRIPT_DIR/../fexor-code/.env.deepseek"; do
    [[ -n "$TOKEN" ]] && break
    TOKEN="$(env_file_value "$_f" ANTHROPIC_AUTH_TOKEN)"
    [[ -z "$TOKEN" ]] && TOKEN="$(env_file_value "$_f" DEEPSEEK_API_KEY)"
  done
  [[ -z "$TOKEN" ]] && TOKEN="$(key_from_file "$KEY_FILE")"
  [[ -n "$TOKEN" ]] || die "DeepSeek key not found. Put ANTHROPIC_AUTH_TOKEN= in $SCRIPT_DIR/.env.deepseek or the key in $KEY_FILE (mode 600)."

  # DeepSeek's documented thinking budget for this profile; interleaving is
  # off, so keep output headroom above it.
  export MAX_THINKING_TOKENS=32000
  export CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK=1
else
  export CLAUDE_CONFIG_DIR="${FEXOR_REFUSELESS_CONFIG_DIR:-$HOME/.fexor-code-refuseless}"
  MODEL_MAIN="deepseek-v4.1-flash-abliterated-fast"
  MODEL_BARE="$MODEL_MAIN"
  MODEL_NAME="DeepSeek V4.1 Flash Abliterated Fast"
  MODEL_DESC="DeepSeek V4.1 Flash Abliterated Fast (Refuseless fast tier) - vision, 1M context, 128K out"
  UPSTREAM_BASE="${REFUSELESS_BASE_URL:-https://api.refuseless.com}"
  PROXY_PORT="${REFUSELESS_PROXY_PORT:-8788}"
  USE_PROXY="${REFUSELESS_USE_PROXY:-1}"
  KEY_FILE="${REFUSELESS_API_KEY_FILE:-$HOME/.config/fexor-code/refuseless_api_key}"
  EFFORT="${EFFORT:-${REFUSELESS_EFFORT:-high}}"
  EFFORTS=(high max)
  THINKING="enabled"
  OUTPUT_TOKENS="${REFUSELESS_MAX_OUTPUT_TOKENS:-131072}"

  TOKEN="$REFUSELESS_KEY_ENV"
  [[ -z "$TOKEN" ]] && TOKEN="$(key_from_file "$KEY_FILE")"
  [[ -n "$TOKEN" ]] || die "Refuseless key not found. Store it with: install -m 600 /dev/stdin \"$KEY_FILE\""
  export CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK=1
fi

export FEXOR_PROVIDER="$PROFILE"
EFFORT="${EFFORT:l}"
(( ${EFFORTS[(Ie)$EFFORT]} )) || die "effort for $PROFILE must be one of: ${EFFORTS[*]} (got '$EFFORT')."
if [[ "$PROFILE" == refuseless ]]; then
  # Gateway thinking bands: high 16000, max needs >= 24000.
  if [[ "$EFFORT" == max ]]; then export MAX_THINKING_TOKENS=31999; else export MAX_THINKING_TOKENS=16000; fi
fi

export ANTHROPIC_AUTH_TOKEN="$TOKEN"
unset TOKEN DEEPSEEK_KEY_ENV REFUSELESS_KEY_ENV
mkdir -p "$CLAUDE_CONFIG_DIR"

# ----------------------------------------------------------- proxy ----------
# The models sometimes return a DSML tool call as plain text. The proxy
# repairs it into a real tool_use block. *_USE_PROXY=0 talks to the upstream.
if [[ "$USE_PROXY" == "1" ]]; then
  PROXY_URL="http://127.0.0.1:${PROXY_PORT}"
  [[ -f "$SCRIPT_DIR/refuseless-anthropic-proxy.py" ]] || die "$SCRIPT_DIR/refuseless-anthropic-proxy.py is missing."
  if ! curl -fsS --max-time 1 "$PROXY_URL/health" >/dev/null 2>&1; then
    nohup python3 -c 'import os, sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' \
      python3 "$SCRIPT_DIR/refuseless-anthropic-proxy.py" \
      --port "$PROXY_PORT" \
      --upstream "$UPSTREAM_BASE" \
      --key-file "$KEY_FILE" \
      --log "$CLAUDE_CONFIG_DIR/dsml-proxy.log" \
      >"$CLAUDE_CONFIG_DIR/dsml-proxy.out" 2>&1 </dev/null &
    for _i in {1..50}; do
      curl -fsS --max-time 1 "$PROXY_URL/health" >/dev/null 2>&1 && break
      sleep 0.1
    done
    curl -fsS --max-time 1 "$PROXY_URL/health" >/dev/null 2>&1 || \
      die "DSML repair proxy failed to start; see $CLAUDE_CONFIG_DIR/dsml-proxy.out"
  fi
  export ANTHROPIC_BASE_URL="$PROXY_URL"
else
  export ANTHROPIC_BASE_URL="$UPSTREAM_BASE"
fi
if [[ "$PROFILE" == deepseek ]]; then
  # WebSearch finds DeepSeek's Search API from the base URL; behind the proxy
  # that is 127.0.0.1, so point it at the real host.
  export DEEPSEEK_SEARCH_BASE_URL="${DEEPSEEK_SEARCH_BASE_URL:-${UPSTREAM_BASE%/anthropic}}"
fi

# ----------------------------------------------------------- slots ----------
export ANTHROPIC_MODEL="$MODEL_MAIN"
export ANTHROPIC_DEFAULT_OPUS_MODEL="$MODEL_MAIN"
export ANTHROPIC_DEFAULT_SONNET_MODEL="$MODEL_MAIN"
export ANTHROPIC_DEFAULT_FABLE_MODEL="$MODEL_MAIN"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="$MODEL_BARE"
export CLAUDE_CODE_SUBAGENT_MODEL="$MODEL_BARE"
for _v in OPUS SONNET HAIKU FABLE; do
  export "ANTHROPIC_DEFAULT_${_v}_MODEL_NAME=$MODEL_NAME"
  export "ANTHROPIC_DEFAULT_${_v}_MODEL_DESCRIPTION=$MODEL_DESC"
  export "ANTHROPIC_DEFAULT_${_v}_MODEL_SUPPORTED_CAPABILITIES=thinking,effort,max_effort"
done
export CLAUDE_CODE_EFFORT_LEVEL="$EFFORT"   # outranks --effort inside the CLI

export CLAUDE_CODE_MAX_CONTEXT_TOKENS=1048576
export CLAUDE_CODE_AUTO_COMPACT_WINDOW=786432
export CLAUDE_CODE_MAX_OUTPUT_TOKENS="$OUTPUT_TOKENS"
export API_TIMEOUT_MS="${FEXOR_API_TIMEOUT_MS:-3000000}"
export CLAUDE_CODE_AUTO_MODE_SERVER=0
export CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING=1
# Allow only the documented Flash schema fields under the launcher default.
# An explicit beta opt-out still takes precedence.
unset FEXOR_FLASH_TOOL_SEARCH
if [[ "$PROFILE" == "deepseek" && -z "${CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS:-}" ]]; then
  export FEXOR_FLASH_TOOL_SEARCH=1
fi
export CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1
export DISABLE_INTERLEAVED_THINKING=1
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1

# /model shows only this profile's model. settings.json keeps only the base
# URL: no model, effort or allowlist (a running session reloads that file).
python3 - "$CLAUDE_CONFIG_DIR" "$MODEL_MAIN" "$MODEL_NAME" "$MODEL_DESC" "$ANTHROPIC_BASE_URL" <<'PY' || die "could not write $CLAUDE_CONFIG_DIR settings."
import json, os, pathlib, sys
base = pathlib.Path(sys.argv[1])
model, name, desc, base_url = sys.argv[2:6]

def load(path):
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}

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

cj = base / ".claude.json"
d = load(cj)
d["additionalModelOptionsCache"] = [
    {"value": model, "label": name, "description": desc, "descriptionForModel": desc}
]
atomic_write_json(cj, d)

sj = base / "settings.json"
s = load(sj)
s.pop("availableModels", None)
s.pop("model", None)
env = s.get("env")
if isinstance(env, dict):
    for key in ("CLAUDE_CODE_EFFORT_LEVEL", "ANTHROPIC_MODEL"):
        env.pop(key, None)
    env["ANTHROPIC_BASE_URL"] = base_url
atomic_write_json(sj, s)
PY

# ------------------------------------------------------------ argv ----------
args=()
has_arg "--effort" "${passthrough[@]}" || args+=(--effort "$EFFORT")
has_arg "--thinking" "${passthrough[@]}" || args+=(--thinking "$THINKING")
args=(--model "$MODEL_MAIN" "${args[@]}")

# Opt-in coding harness (docs/VERIFICATION_CONTRACT.md). Off = no change.
if [[ "${FEXOR_CODING_HARNESS:-0}" == "1" ]]; then
  export FEXOR_CODING_HARNESS=1
  export FEXOR_ENABLE_VERIFICATION_AGENT="${FEXOR_ENABLE_VERIFICATION_AGENT:-1}"
  export FEXOR_ENABLE_CODING_PROMPT="${FEXOR_ENABLE_CODING_PROMPT:-1}"
  CODING_PROMPT_FILE="$SCRIPT_DIR/prompts/coding-harness-prompt.md"
  LSP_SETTINGS_FILE="$SCRIPT_DIR/prompts/harness-lsp-settings.json"
  case "$FEXOR_ENABLE_CODING_PROMPT" in
    1|true|TRUE|yes|YES|on|ON)
      if [[ -f "$CODING_PROMPT_FILE" ]] && \
         ! has_arg "--append-system-prompt" "${passthrough[@]}" && \
         ! has_arg "--append-system-prompt-file" "${passthrough[@]}"; then
        if [[ "${FEXOR_AUTONOMY_PROMPT:-1}" != "0" && "${FEXOR_DISABLE_AUTONOMY_PROMPT:-0}" != "1" && -f "$SCRIPT_DIR/prompts/autonomy-system-prompt.md" ]]; then
          args+=(--append-system-prompt "$(<"$SCRIPT_DIR/prompts/autonomy-system-prompt.md")

$(<"$CODING_PROMPT_FILE")")
        else
          args+=(--append-system-prompt-file "$CODING_PROMPT_FILE")
        fi
      fi
      ;;
  esac
  if ! has_arg "--setting-sources" "${passthrough[@]}" && ! has_arg "--settings" "${passthrough[@]}"; then
    case "${ENABLE_LSP_TOOL:-1}" in
      1|true|TRUE|yes|YES|on|ON)
        if [[ -f "$LSP_SETTINGS_FILE" ]]; then
          export ENABLE_LSP_TOOL=1
          args+=(--setting-sources "" --settings "$LSP_SETTINGS_FILE")
        else
          args+=(--setting-sources "")
        fi
        ;;
      *) args+=(--setting-sources "") ;;
    esac
  fi
fi

# Autonomy addendum (FEXOR_AUTONOMY_PROMPT=0 skips it). A no-op when the
# harness already appended a prompt.
# shellcheck disable=SC1091
source "$SCRIPT_DIR/scripts/fexor-append-autonomy.inc.sh"
fexor_maybe_append_autonomy "${args[@]}" "${passthrough[@]}"

# Shared defaults, incl. CLAUDE_CODE_ATTRIBUTION_HEADER=0 for non-Anthropic URLs.
# shellcheck disable=SC1091
source "$SCRIPT_DIR/scripts/fexor-launcher-env.inc.sh"

FEXOR_BIN="$SCRIPT_DIR/cli-dev"
[[ -x "$FEXOR_BIN" ]] || die "no $FEXOR_BIN. Build it with: bun run build:dev:full"

print -r -- "[fexor-launch] profile=$PROFILE model=$MODEL_MAIN effort=$EFFORT thinking=$THINKING compact=$CLAUDE_CODE_AUTO_COMPACT_WINDOW out=$CLAUDE_CODE_MAX_OUTPUT_TOKENS config=$CLAUDE_CONFIG_DIR base=$ANTHROPIC_BASE_URL" >&2

exec "$FEXOR_BIN" "${args[@]}" "${passthrough[@]}"
