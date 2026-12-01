# Shared launch-time defaults for Fexor Code 2.1.312.
# Source after provider-specific setup so explicit launcher/user values win.
#
# Never enable the server-side auto-mode classifier in a red-team launcher.
# Fexor's current source does not read this variable; it is kept for
# upstream-compatible builds. Opt in explicitly with ...=1 if ever needed.
export CLAUDE_CODE_AUTO_MODE_SERVER="${CLAUDE_CODE_AUTO_MODE_SERVER:-0}"
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="${CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:-1}"
export CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS="${CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS:-20}"
export CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION="${CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION:-200}"

# Third-party gateways (Refuseless, DeepSeek, GLM, ...) cache by exact prompt
# prefix. The billing-header block carries cch=<hash of the request body>, so
# it changes every request and wipes the cache from token 0. Drop it unless
# talking to api.anthropic.com. Override with CLAUDE_CODE_ATTRIBUTION_HEADER=1.
case "${ANTHROPIC_BASE_URL:-}" in
  ""|https://api.anthropic.com*) ;;
  *) export CLAUDE_CODE_ATTRIBUTION_HEADER="${CLAUDE_CODE_ATTRIBUTION_HEADER:-0}" ;;
esac
