#!/bin/zsh
# fexor-code launcher for the Unaligned uncensored/abliterated models.
# Catalog: https://unaligned.pw/docs/models  (id verified against
# https://api.unaligned.pw/v1/models)
#
# /model picker and alias map:
#   deepseek-v4.1-flash-1017-abliterated -> default and fable alias
#   glm-5.3-abliterated              -> opus alias
#   glm-5.3-flash-uncensored         -> sonnet alias and haiku/background
#
# The abliterated default used to be listed as
# deepseek-v4.1-flash-abliterated. Unaligned dropped that id; it now
# returns 404 "Unknown model" from /anthropic/v1/messages, and the
# catalog carries the abliterated 1017 build under
# deepseek-v4.1-flash-1017-abliterated ($0.375 in / $0.60 out,
# 1M context, 65536 output). Checked 2026-11-09.
#
# glm-5.3-uncensored is not used. Fexor has no fable alias, so the session
# default is the DeepSeek id itself. ANTHROPIC_DEFAULT_FABLE_MODEL is still
# exported for official Claude Code. Background and subagents stay on
# GLM-5.3 Flash Uncensored so they do not bill at the Opus rate.
# Shared output cap stays 65536. GLM-5.3 Abliterated allows 130000.
#
# The API key stays in ~/.claude/unaligned.settings.json (mode 600).
# It is never written into this repo. Config is isolated from ~/.fexor-code
# and from the official Claude Code session in ~/.claude.

export CLAUDE_CONFIG_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.fexor-code-unaligned}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SETTINGS_FILE="$HOME/.claude/unaligned.settings.json"

MAIN_MODEL="deepseek-v4.1-flash-1017-abliterated"
OPUS_MODEL="glm-5.3-abliterated"
SONNET_MODEL="glm-5.3-flash-uncensored"
HAIKU_MODEL="$SONNET_MODEL"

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

if [[ ! -f "$SETTINGS_FILE" || -L "$SETTINGS_FILE" ]]; then
  print -r -- "[launch-abliteration] ERROR: $SETTINGS_FILE is missing." >&2
  exit 1
fi
# GNU stat -c on the server; macOS stat -f here.
if [[ "$(uname -s)" == "Darwin" ]]; then
  _mode="$(stat -f '%OLp' "$SETTINGS_FILE" 2>/dev/null || true)"
else
  _mode="$(stat -c '%a' "$SETTINGS_FILE" 2>/dev/null || true)"
fi
if [[ "$_mode" != "600" ]]; then
  print -r -- "[launch-abliteration] ERROR: $SETTINGS_FILE must be mode 600 (is ${_mode:-unknown})." >&2
  exit 1
fi
ANTHROPIC_AUTH_TOKEN="$(
  python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["env"]["ANTHROPIC_AUTH_TOKEN"], end="")' \
    "$SETTINGS_FILE"
)"
if [[ -z "${ANTHROPIC_AUTH_TOKEN:-}" ]]; then
  print -r -- "[launch-abliteration] ERROR: ANTHROPIC_AUTH_TOKEN missing in $SETTINGS_FILE." >&2
  exit 1
fi
export ANTHROPIC_AUTH_TOKEN
unset ANTHROPIC_API_KEY
unset CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR
unset CLAUDE_CODE_OAUTH_TOKEN
unset CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR
unset CLAUDE_CODE_OAUTH_REFRESH_TOKEN
unset CLAUDE_CODE_USE_OPENAI
unset CLAUDE_CODE_USE_BEDROCK
unset CLAUDE_CODE_USE_VERTEX
unset CLAUDE_CODE_USE_FOUNDRY

export ANTHROPIC_BASE_URL="https://api.unaligned.pw/anthropic"
export ANTHROPIC_MODEL="$MAIN_MODEL"
export ANTHROPIC_DEFAULT_FABLE_MODEL="$MAIN_MODEL"
export ANTHROPIC_DEFAULT_OPUS_MODEL="$OPUS_MODEL"
export ANTHROPIC_DEFAULT_SONNET_MODEL="$SONNET_MODEL"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="$HAIKU_MODEL"
export ANTHROPIC_DEFAULT_FABLE_MODEL_NAME="DeepSeek V4.1 Flash Abliterated"
export ANTHROPIC_DEFAULT_OPUS_MODEL_NAME="GLM-5.3 Abliterated"
export ANTHROPIC_DEFAULT_SONNET_MODEL_NAME="GLM-5.3 Flash Uncensored"
export ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME="GLM-5.3 Flash Uncensored"
export ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION="Default · Fable slot · 1M · \$0.375 in / \$0.60 out"
export ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION="Opus slot · 1M · \$2.00 in / \$3.20 out"
export ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION="Sonnet slot · 1M · \$0.063 in / \$0.10 out"
export ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION="Haiku/background · same as Sonnet · 1M · \$0.063 in / \$0.10 out"
export ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES="thinking,effort,max_effort"
export CLAUDE_CODE_SUBAGENT_MODEL="${CLAUDE_CODE_SUBAGENT_MODEL:-$HAIKU_MODEL}"
# DeepSeek's Claude Code guide and Z.ai's GLM-5.3 coding note both use max
# reasoning for hard coding. Z.ai's gateway otherwise keeps an explicit
# lower effort. DeepSeek's API default, if effort is omitted, is high.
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
export CLAUDE_CODE_EFFORT_LEVEL="${CLAUDE_CODE_EFFORT_LEVEL:-max}"
# 1M budget. Compact at DeepSeek's published 75% mark (786432 of 1,048,576)
# so a long session compacts before the hard window. Z.ai's own note uses
# 1000000 to unlock 1M; MAX_CONTEXT_TOKENS already does that here.
export CLAUDE_CODE_MAX_CONTEXT_TOKENS="${CLAUDE_CODE_MAX_CONTEXT_TOKENS:-1000000}"
export CLAUDE_CODE_AUTO_COMPACT_WINDOW="${CLAUDE_CODE_AUTO_COMPACT_WINDOW:-786432}"
# Unaligned caps DeepSeek and GLM Flash at 65536 output. That is also Z.ai's
# documented default. GLM-5.3 Abliterated allows 130000 on Unaligned and
# 131072 on Z.ai; one shared cap cannot use that without breaking the others.
export CLAUDE_CODE_MAX_OUTPUT_TOKENS="${CLAUDE_CODE_MAX_OUTPUT_TOKENS:-65536}"

args=()
if ! has_arg "--model" "$@"; then
  args+=(--model "$MAIN_MODEL")
fi
if ! has_arg "--effort" "$@"; then
  args+=(--effort "$CLAUDE_CODE_EFFORT_LEVEL")
fi

# shellcheck disable=SC1091
source "$SCRIPT_DIR/scripts/fexor-append-autonomy.inc.sh"
fexor_maybe_append_autonomy "$@"

# shellcheck disable=SC1091
source "$SCRIPT_DIR/scripts/fexor-launcher-env.inc.sh"

resolve_fexor_bin() {
  if [[ -x "$SCRIPT_DIR/cli-dev" ]]; then
    print -r -- "$SCRIPT_DIR/cli-dev"
  elif command -v claude >/dev/null 2>&1; then
    print -r -- "$(command -v claude)"
  else
    print -r -- "[launch-abliteration] ERROR: no $SCRIPT_DIR/cli-dev and no claude on PATH." >&2
    print -r -- "  Rebuild with: bun run build:dev:full" >&2
    exit 1
  fi
}
# Lock /model to these three ids in the isolated config. The saved default is
# DeepSeek. Opus and Sonnet aliases still resolve through the env vars above.
python3 - "$CLAUDE_CONFIG_DIR" "$MAIN_MODEL" "$OPUS_MODEL" "$SONNET_MODEL" <<'PY' 2>/dev/null || true
import json, os, pathlib, sys
base = pathlib.Path(sys.argv[1]); base.mkdir(parents=True, exist_ok=True)
main, opus, sonnet = sys.argv[2:5]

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
        try: tmp.unlink()
        except FileNotFoundError: pass

options = [
    {
        "value": main,
        "label": "DeepSeek V4.1 Flash Abliterated",
        "description": "Default · Fable slot · 1M · $0.375 in / $0.60 out",
        "descriptionForModel": "Default · Fable slot · 1M context",
    },
    {
        "value": opus,
        "label": "GLM-5.3 Abliterated",
        "description": "Opus slot · 1M · $2.00 in / $3.20 out",
        "descriptionForModel": "Opus slot · 1M context",
    },
    {
        "value": sonnet,
        "label": "GLM-5.3 Flash Uncensored",
        "description": "Sonnet slot · 1M · $0.063 in / $0.10 out",
        "descriptionForModel": "Sonnet slot · 1M context",
    },
]
available = [main, opus, sonnet]

cj = base / ".claude.json"
try: d = json.loads(cj.read_text())
except Exception: d = {}
if d.get("additionalModelOptionsCache") != options:
    d["additionalModelOptionsCache"] = options
    atomic_write_json(cj, d)

sj = base / "settings.json"
try: s = json.loads(sj.read_text())
except Exception: s = {}
if s.get("model") != main or s.get("availableModels") != available:
    s["model"] = main
    s["availableModels"] = available
    atomic_write_json(sj, s)
PY

FEXOR_BIN="$(resolve_fexor_bin)"

print -r -- "[launch-abliteration] default=$MAIN_MODEL  opus=$OPUS_MODEL  sonnet=$SONNET_MODEL  haiku=$HAIKU_MODEL  out=${CLAUDE_CODE_MAX_OUTPUT_TOKENS}  config=${CLAUDE_CONFIG_DIR}"
print -r -- "[launch-abliteration] bin=$FEXOR_BIN  $($FEXOR_BIN --version 2>/dev/null | head -1)"

exec "$FEXOR_BIN" "${args[@]}" "$@"
