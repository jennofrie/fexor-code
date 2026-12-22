# Fexor Flash profiles and prompt caching

20 December 2026 · macOS, Ubuntu and Windows 11

## Which provider is active?

| Command | Endpoint | Model on the wire | Local port |
| --- | --- | --- | --- |
| `fexor-c0de` or `fexor-c0de refuseless` | `https://api.refuseless.com/v1/messages` | `deepseek-v4.1-flash-abliterated-fast` | 18788 |
| `fexor-c0de deepseek` | `https://api.deepseek.com/anthropic/v1/messages` | `deepseek-flash` | 18789 |

Refuseless selects its Fast Abliterated tier. The launcher pins the identifier shown above. The service controls the underlying release. The official profile uses the [DeepSeek model alias](https://api-docs.deepseek.com/quick_start/pricing/). `[1m]` is a local context setting. Keep a conversation on one provider, model and effort where possible. The services maintain independent caches and balances.

In a checkout, run `./fexor-c0de` on macOS and Ubuntu or `.\windows\fexor-c0de.cmd` in PowerShell. Append `--version` to check startup without inference. Legacy `fexor-launch.sh` and direct `windows/launch-deepseek.ps1` invocations retain their original DeepSeek default. `FEXOR_PROFILE` can override the new command's default. An explicit leading provider name wins.

## Credentials and profile settings

Configure only the profiles you use. Keep secrets out of the repository, command arguments, issue reports and screenshots. The launchers resolve credentials on the machine running the command.

| Profile | Provider environment variable | Default local key file | Configuration directory |
| --- | --- | --- | --- |
| `refuseless` | `REFUSELESS_API_KEY` | `~/.config/fexor-code/refuseless_api_key` | `~/.fexor-code-refuseless` |
| `deepseek` | `DEEPSEEK_API_KEY` | `~/.config/fexor-code/deepseek_api_key` | `~/.fexor-code` |

- On macOS and Ubuntu, use regular, non-symlink key files with mode `0600`. On Windows, `~` denotes the current user’s home. Restrict file access to that account.
- The matching provider variable takes precedence. For official DeepSeek the launcher also checks existing local `.env.deepseek` configuration before the key file. This can include a sibling `fexor-code-main` or `fexor-code` checkout. Windows also checks the legacy Desktop installation. Verify the new profile works independently before moving any such directory.
- Override key file locations with `REFUSELESS_API_KEY_FILE` or `DEEPSEEK_API_KEY_FILE`. Each profile needs its own credential.
- Both profiles set a 1,048,576-token client context budget and a 786,432-token compaction window. The Refuseless default output limit is 131,072 tokens with high effort. Official DeepSeek defaults to 64,000 with max effort. The Unix launcher additionally supports `REFUSELESS_MAX_OUTPUT_TOKENS` and `DEEPSEEK_MAX_OUTPUT_TOKENS`.
- Select a profile by name. The launchers pin the model for the main session and subagents and reject a separate `--model` override. Official Flash can use deferred Tool Search. Refuseless uses ordinary declarations.

## Startup and updates

Build with `bun run build:dev:full`. Run `./cli-dev --version` or `.\cli-dev.exe --version` to check the binary independently. Then run the matching wrapper with `--version` to check profile loading and the default proxy route without an inference request.

`scripts/ensure-proxy.py` verifies the upstream, protocol 2, duplicate suppression, request references and DSML repair version 2. A cold Windows port check may take several seconds. A running proxy keeps its loaded parser until it exits.

When the default port hosts an older matching Fexor proxy, new launches can use `18790` for Refuseless or `18791` for DeepSeek. The launcher reports the selected address. Existing clients keep their original connection. Explicit `REFUSELESS_PROXY_PORT` or `DEEPSEEK_PROXY_PORT` overrides stay pinned. A different service or mismatched provider stops startup. Finish any outstanding work before retiring an old proxy. Starting a separate process creates a separate in-memory replay cache.

## Diagnose incomplete tool markup

Stray closing tags like `</｜DSML｜ invoke>` indicate malformed output. Only provider usage counters can establish how much input was cached.

- The proxy buffers adjacent plain text until a non-text boundary or the end of the message. It preserves fenced, inline-code and directly quoted examples. Use a code fence for literal protocol examples.
- A converted call needs a declared tool name, closed invocation, complete parameters and any required fields listed by the tool. A missing tool name is never guessed from argument names. Native calls survive a malformed text neighbor.
- Ordinary prose survives orphan closing tags. If no visible text or tool survives, Fexor displays a local incomplete-markup notice. Check the actual tool result before assuming work was done.
- An incomplete reply can reach callers already waiting on that request. It leaves no completed replay entry. The parser makes no follow-up request. A subsequent manual resend may start a new billable generation.

Check the port printed at startup with `curl -fsS http://127.0.0.1:18788/health` on Unix or `Invoke-RestMethod http://127.0.0.1:18788/health` in PowerShell. Substitute the active port. Look for `dsml_repair_version` equal to `2`, `upload_recovery` equal to `true` and `dsml_counts`. If an already-running proxy predates `upload_recovery`, wait for active turns to finish and restart it so the new process loads the updated handler.

| Counter | Meaning |
| --- | --- |
| `incomplete_runs` | Groups of adjacent text with at least one rejected or incomplete DSML fragment. Multiple tags can count as one group. |
| `repaired_calls` | DSML calls converted to tool blocks after duplicate filtering. Conversion does not prove execution. |

Counters are local to that proxy process, reset on restart and contain no content or request identifiers. A local replay bypasses parsing and leaves both counts unchanged.

## How Fexor limits repeat charges

1. **Provider prefix reuse.** [DeepSeek caching](https://api-docs.deepseek.com/guides/kv_cache/) is automatic and best effort. Reuse requires a persisted matching prefix. Cache creation can take seconds. New content, changed tools, a different system prefix, compaction or eviction can reduce hits. [Refuseless pricing](https://refuseless.com/pricing) also discounts matching prefixes. Both [DeepSeek Messages](https://api-docs.deepseek.com/guides/anthropic_api/) and [Refuseless Messages](https://docs.refuseless.com/api/messages) ignore Anthropic cache markers. Fexor keeps the text representation stable as turns are appended and orders MCP entries deterministically within their existing slots. It preserves message content, thinking blocks and tool calls. It does not omit history or silently substitute summaries.
2. **Local duplicate suppression.** The repair proxy coalesces identical concurrent requests and temporarily reuses successful completed replies. The default cache holds up to 32 completed responses in process memory for up to 600 seconds, pruned at request time. It checks the request path, body and selected headers including authentication. This window is independent of provider cache duration. A restarted proxy, a changed request or an evicted entry can result in a fresh generation. Disable the proxy with `DEEPSEEK_USE_PROXY=0` or `REFUSELESS_USE_PROXY=0` to use the direct endpoint without local replay. The launcher checks the expected upstream and proxy protocol before use.
3. **Failure handling.** Invalid JSON, malformed content, incomplete streams and disconnected owners cannot publish a completed reply. Waiting callers wake on failure. If an upstream rejects a large upload early (such as `413`, `429`, `502` or `503`) and closes the socket mid-write, the proxy reads and forwards that HTTP error response instead of turning it into an opaque `502 Broken pipe`. If the connection drops before the full request is queued to the socket with no HTTP response, the proxy retries once on a fresh connection and emits `x-should-retry: true` on persistent pre-delivery or pre-connect failures (`ConnectionRefusedError`, DNS errors). Post-send resets, timeouts and unconfirmed server errors remain marked `x-should-retry: false`, and by default these profiles suppress streaming fallback and ambiguous automatic retries. Confirmed pre-connect failures, capacity rejections and explicit server retry signals can still follow retry policy. A manual retry can incur a new charge if the original generation ran. Check the provider's usage first when an expensive request is interrupted.

## Choose recovery behavior

Leave `FEXOR_RECOVERY_MODE` unset for conservative handling on both profiles. For an explicit trial, set `FEXOR_RECOVERY_MODE=compatibility` before launching. One unhinted initial HTTP 500 can trigger a delayed streaming retry. A clean EOF after a message start and before content can trigger one non-stream request. `CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK=1` disables that replacement. The replacement can incur a new charge. Changing the stream flag changes the request identity.

A partial answer, dispatched tool, cancellation, explicit no-retry signal or local replay blocks the speculative replacement. A buffered stream needs the repair proxy’s early-EOF marker. Malformed DSML in a completed response does not set that marker.

## Reading costs

Open `/cost` after a normal turn. The display separates uncached input and cached input. The reuse percentage is cached input divided by their sum. For either Messages API, final usage counters replace provisional counters including explicit zeroes. The SDK can receive initial zeroes before the provider sends its final totals. The local proxy labels replayed responses so the streaming path can avoid counting the same generation twice.

The Flash activity section groups work by purpose in this process. It retains the last eight settled usage rows in memory and shows an eight-character suffix if the provider supplies a recognized request header. A local replay contributes no second estimated cost. Unsettled attempts include errors and interrupted responses. They are neither proof of billing nor proof of a free turn. Other terminals and worker processes have their own totals.

Use `FEXOR_TASK_LABELS=local` for local assistant-message counts (the Flash default), `off` to disable work labels, or `model` to restore generated labels. In a one-tool synthetic turn, local labels took two requests versus three with generated labels on each profile. That difference measures request count for the fixture only.

| Published USD per million tokens | Uncached input | Cached input | Output |
| --- | ---: | ---: | ---: |
| [Refuseless Fast](https://refuseless.com/pricing) | 0.12 | 0.025 | 0.45 |
| [DeepSeek off-peak](https://api-docs.deepseek.com/quick_start/pricing/) | 0.15 | 0.003 | 0.60 |
| [DeepSeek peak](https://api-docs.deepseek.com/quick_start/pricing/) | 0.30 | 0.006 | 1.20 |

DeepSeek weekday peak windows are 01:00–04:00 and 06:00–10:00 UTC. The estimator uses the UTC clock at accounting time. It can overstate Chinese public holidays, which DeepSeek bills off-peak. The estimate excludes account-specific discounts and charges without a completed usage event. Historical totals can include earlier estimates. Use the provider bill for reconciliation.

For example, 100,000 fully cached input tokens still cost about $0.0025 on Refuseless Fast, or $0.0003–$0.0006 on official DeepSeek, before any new input and output. Seeing the full context length on each turn is expected. Look at the split, how many model calls ran and the billed provider amounts.

## If a turn costs more than expected

1. Wait for the dashboard row to settle. A running input count alone tells you nothing about the final hit rate. Match the request suffix if supplied and separate each provider and terminal.
2. Check the launch banner for the selected profile and port. Compare `/cost` against provider usage for the same time window. A single user turn may involve several generations, including tools, subagents and memory extraction.
3. Separate new input, cached input and output. A second generation with a matching prefix can still carry input and output charges. A local replay requires an identical request and a matching entry in the same running proxy.
4. If cached input drops, check whether the model, effort, MCP tools, system context or compacted history changed. A provider can also evict a prefix. The local ten-minute replay window says nothing about provider retention.
5. For an interrupted response, check whether the provider recorded usage before retrying. A missing terminal usage event can leave the local estimate below the actual charge.

## Offline verification

- `python3 -B trials/workflow_loopback.py` drives both compiled Unix launcher profiles through a temporary proxy after a full build. It checks steady prefixes, retry limits, final counters and workflow reuse.
- `python3 -B trials/proxy_stream_test.py` covers 32 cases including cross-block splits, literal examples, orphan tags, required arguments, native calls, replay eviction, waiting callers, counters, launcher selection, early upload-error recovery, single pre-delivery broken-pipe retry, retryable pre-connect signaling and non-retryable post-send resets. On Windows use `python`.
- `bun run trials/wire.ts` captures synthetic SDK parameters for both providers, including restored history and reordered MCP registrations. The stream-reset case drives the real streaming executor with a simulated write and checks for one result and no fallback.
- `bun run trials/cache.ts` checks final totals, zero overrides, local replay, estimates and seven failure statuses per profile. These standalone tests mock inference.
- `./trials/check.sh --suite` and `./trials/check-diff.sh` are the Ubuntu regression commands. Use `bun run build:dev:full` and `bun run build` for the interactive and stable binaries. Windows builds end in `.exe`.

These checks cannot measure a live cache-hit rate, verify account balances, authenticate against either service or demonstrate savings on a paid workload.
