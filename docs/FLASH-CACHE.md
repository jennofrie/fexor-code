# Fexor Flash profiles and prompt caching

19 December 2026 · macOS, Ubuntu and Windows 11

## Which provider is active?

| Command | Endpoint | Model on the wire | Local port |
| --- | --- | --- | --- |
| `fexor-c0de` or `fexor-c0de refuseless` | `https://api.refuseless.com/v1/messages` | `deepseek-v4.1-flash-abliterated-fast` | 18788 |
| `fexor-c0de deepseek` | `https://api.deepseek.com/anthropic/v1/messages` | `deepseek-flash` | 18789 |

Both target the December 1214 generation. The Refuseless profile selects its Fast Abliterated tier. The official profile uses the [DeepSeek model alias](https://api-docs.deepseek.com/quick_start/pricing/). `[1m]` is a local context setting. Keep a conversation on one provider, model and effort where possible. The services maintain independent caches and balances.

In a checkout, run `./fexor-c0de` on macOS and Ubuntu or `.\windows\fexor-c0de.cmd` in PowerShell. Append `--version` to check startup without inference. Legacy `fexor-launch.sh` and direct `windows/launch-deepseek.ps1` invocations retain their original DeepSeek default. `FEXOR_PROFILE` can override the new command's default. An explicit leading provider name wins.

The launcher resolves credentials locally. Refuseless uses the existing profile key file in `~/.config/fexor-code` or the provider environment variable. DeepSeek uses its existing local profile, a provider variable or a configured key file. The Mac references the retained `fexor-code-main` installation, Ubuntu retains the trial folder's local profile, and Windows supports the existing Desktop installation. Keep these sources available. The launchers never require committing credentials. The default profile directories remain `~/.fexor-code-refuseless` and `~/.fexor-code`.

## What prevents repeat charges?

1. **Provider prefix reuse.** [DeepSeek caching](https://api-docs.deepseek.com/guides/kv_cache/) is automatic and best effort. Reuse requires a persisted matching prefix. Cache creation can take seconds. New content, changed tools, a different system prefix, compaction or eviction can reduce hits. [Refuseless pricing](https://refuseless.com/pricing) also discounts matching prefixes. Both [DeepSeek Messages](https://api-docs.deepseek.com/guides/anthropic_api/) and [Refuseless Messages](https://docs.refuseless.com/api/messages) ignore Anthropic cache markers. Fexor keeps the text representation stable as turns are appended and orders MCP entries deterministically within their existing slots. It preserves message content, thinking blocks and tool calls. It does not omit history or silently substitute summaries.
2. **Local duplicate suppression.** The repair proxy coalesces identical concurrent requests and temporarily reuses successful completed replies. The default cache holds up to 32 completed responses in process memory for up to 600 seconds, pruned at request time. It checks the request path, body and selected headers including authentication. This window is independent of provider cache duration. A restarted proxy, a changed request or an evicted entry can result in a fresh generation. Disable the proxy with `DEEPSEEK_USE_PROXY=0` or `REFUSELESS_USE_PROXY=0` to use the direct endpoint without local replay. The launcher checks the expected upstream and proxy protocol before use.
3. **Failure handling.** Invalid JSON, malformed content, incomplete streams and disconnected owners cannot publish a completed reply. Waiting callers wake on failure. These profiles suppress streaming fallback and ambiguous automatic retries, including timeouts and unconfirmed server errors. Explicit pre-connect failures and capacity rejections can still follow retry policy. A manual retry can incur a new charge if the original generation ran. Check the provider's usage first when an expensive request is interrupted.

## Reading costs

Open `/cost` after a normal turn. The display separates uncached input and cached input. The reuse percentage is cached input divided by their sum. For either Messages API, final usage counters replace provisional counters including explicit zeroes. The SDK can receive initial zeroes before the provider sends its final totals. The local proxy labels replayed responses so the streaming path can avoid counting the same generation twice.

| Published USD per million tokens | Uncached input | Cached input | Output |
| --- | ---: | ---: | ---: |
| [Refuseless Fast](https://refuseless.com/pricing) | 0.12 | 0.025 | 0.45 |
| [DeepSeek off-peak](https://api-docs.deepseek.com/quick_start/pricing/) | 0.15 | 0.003 | 0.60 |
| [DeepSeek peak](https://api-docs.deepseek.com/quick_start/pricing/) | 0.30 | 0.006 | 1.20 |

DeepSeek weekday peak windows are 01:00–04:00 and 06:00–10:00 UTC. The estimator uses the UTC clock at accounting time. It can overstate Chinese public holidays, which DeepSeek bills off-peak. The estimate excludes account-specific discounts and charges without a completed usage event. Historical totals can include earlier estimates. Use the provider bill for reconciliation.

For example, 100,000 fully cached input tokens still cost about $0.0025 on Refuseless Fast, or $0.0003–$0.0006 on official DeepSeek, before any new input and output. Seeing the full context length on each turn is expected. Look at the split, how many model calls ran and the billed provider amounts.

## Offline verification

- `python3 trials/proxy_stream_test.py` covers SSE delivery, delayed followers, invalid replies, disconnected owners and retry after eviction. On Windows use `python`.
- `bun run trials/wire.ts` captures synthetic SDK parameters for both providers, including restored history and reordered MCP registrations. The stream-reset case drives the real streaming executor with a simulated write and checks for one result and no fallback.
- `bun run trials/cache.ts` checks final totals, zero overrides, local replay, estimates and seven failure statuses per profile. These standalone tests mock inference.
- `./trials/check.sh --suite` and `./trials/check-diff.sh` are the Ubuntu regression commands. Use `bun run build:dev:full` and `bun run build` for the interactive and stable binaries. Windows builds end in `.exe`.

These checks cannot measure a live cache-hit rate, verify account balances, authenticate against either service or demonstrate savings on a paid workload.
