# Architecture

A map of how `fexor-code` is put together — the boot path, the compile-time
feature-flag system, the streaming agent loop, and how a request is routed and
sized per provider.

## Boot path

The entry point handles version and workflow commands before normal startup. An interactive turn and a headless request use separate front ends for the same query loop. Paths in the diagram are relative to `src/`.

```mermaid
flowchart TD
    A["entrypoints/cli.tsx"] -->|"workflow"| W["services/workflows/command.ts"]
    W --> J["engine.ts and store.ts"]
    J -->|"map worker"| P["New CLI process in print mode"]
    A -->|"Normal startup"| B["main.tsx and setup.ts"]
    P --> B
    B -->|"Interactive"| C["screens/REPL.tsx"]
    B -->|"Headless"| D["cli/print.ts and QueryEngine.ts"]
    C --> Q["query.ts"]
    D --> Q
    Q --> S["services/api/claude.ts"]
    S -->|"Tool requests"| T["Tool scheduling and permission checks"]
    T -->|"Results"| Q
```

Registries assembled at bootstrap and consumed by the loop:

| Registry                                   | Provides                                                 |
| ------------------------------------------ | -------------------------------------------------------- |
| `tools.ts` (`getTools`/`assembleToolPool`) | agent tools (Bash, Read, Edit, MCP, reconstructed tools) |
| `commands.ts` (`getCommands`)              | slash commands                                           |
| `tasks.ts` (`getAllTasks`)                 | background task types                                    |
| `utils/permissions/permissions.ts`         | the permission decision gate                             |

## Runtime coordination

The [harness guide](HARNESS.md) describes the execution loop, provider capabilities, memory commit point and fixture matrix. `query/config.ts` snapshots local switches. Both schedulers read `services/tools/toolConcurrency.ts`. Streaming dispatch signals the request layer once a tool starts, so automatic fallback cannot replay work already in progress.

The interactive `App` supplies diff views via `DiffHost`. The command chooses the injected dialog or toggles panel state. The REPL retains control of the editor, including its stash and input mode. Git polling waits for both statistics and hunk requests to settle before scheduling another refresh.

## The feature-flag system

The [build script](../scripts/build.ts) supplies enabled names to Bun. The `feature()` macro from `bun:bundle` selects branches at compile time. An enabled runtime import must resolve during bundling. Erased type imports can still leave TypeScript diagnostics. See [build variants and current membership](../FEATURES.md).

The workflow command runs independently of `WORKFLOW_SCRIPTS`. A successful build alone cannot verify optional services or native integrations.

## Subsystems

| Directory                                    | Purpose                                                                                                                                                                                   |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/`                                  | API clients (`api/claude.ts`, `withRetry`, `effortSupport`), OAuth/MCP, compaction (`autoCompact`, `microCompact`, `reactiveCompact`, `snipCompact`, `sleepCompact`), analytics **stubs** |
| `services/api/codex-fetch-adapter.ts`        | translates Anthropic Messages → OpenAI Responses for GPT/Codex                                                                                                                            |
| `services/api/nvidia-chat-adapter.ts`        | translates Anthropic Messages ↔ NVIDIA Chat Completions and enforces GLM-5.2, DeepSeek V4-Pro/Flash, and MiniMax M3 limits/reasoning profiles                                             |
| `tools/WebSearchTool/deepseekSearch.ts`      | DeepSeek Search API adapter: ranking, dedup, domain filters, LRU cache, retries                                                                                                           |
| `utils/model/`                               | provider routing, context-window/output/effort resolution, capability overrides                                                                                                           |
| `state/`                                     | single app store (REPL + permission gate)                                                                                                                                                 |
| `hooks/` · `components/`                     | Ink UI                                                                                                                                                                                    |
| `bridge/` · `remote/` · `coordinator/`       | remote-control / multi-agent surfaces (mostly experimental)                                                                                                                               |
| `skills/` · `plugins/` · `voice/` · `tasks/` | extension surfaces                                                                                                                                                                        |

## Model & provider resolution

The [transport selector](../src/utils/model/providers.ts) checks SDK and adapter switches in order. The fallback transport is called `firstParty` internally. A custom base URL can still send Messages requests to a different service on that path.

The Flash wrappers select a profile and endpoint, usually through a local proxy. [Provider capabilities](../src/utils/providerCapabilities.ts) recognize the official hostnames or a profile-marked loopback. Identify the active service using the profile and upstream route. A transport label or model family alone cannot establish billing identity.

### Web search

- Anthropic, Vertex, and Foundry use the server-side `web_search_20250305` tool.
- For official Flash the launchers set `DEEPSEEK_SEARCH_BASE_URL` separately from the Messages proxy. Search uses `POST /v1/tools/search` with the selected provider credential. The Refuseless profile does not configure the official search endpoint.
- Results are ranked by rerank score, authority and date. The adapter canonicalizes URLs, removes duplicates and applies domain filters. Retryable search failures use up to three attempts with bounded backoff. The search cache and budget are independent of message replay and provider prefix reuse.

| Env var                                    |                           Default | Purpose                                  |
| ------------------------------------------ | --------------------------------: | ---------------------------------------- |
| `FEXOR_SEARCH_RESULT_COUNT`                |                               `8` | Results per search (1–20)                |
| `FEXOR_SEARCH_HIT_DETAIL_CHARS`            |                            `1200` | Per-result summary/snippet cap           |
| `FEXOR_SEARCH_MAX_OUTPUT_CHARS`            |                           `12000` | Total formatted search result cap        |
| `FEXOR_SEARCH_CACHE_TTL_MS`                |                          `600000` | Cache TTL; `0` disables                  |
| `FEXOR_SEARCH_CACHE_MAX`                   |                             `100` | Maximum cached queries                   |
| `FEXOR_SEARCH_TIMEOUT_MS`                  |                           `20000` | Per-request timeout                      |
| `DEEPSEEK_SEARCH_BASE_URL`                 | `https://api.deepseek.com` | Unix launcher search origin         |
| `CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION` |                             `200` | Session search budget                    |
| `CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR`  |                             `100` | Budget refill rate; `0` disables refills |

### Context window

[Context resolution](../src/utils/context.ts) checks a positive `CLAUDE_CODE_MAX_CONTEXT_TOKENS` override first. Both Flash launchers set a client budget of 1,048,576 tokens. The separate compaction window controls when the harness tries to reclaim space. Neither setting guarantees how long a provider retains a prefix.

Outside those profiles, resolution can use the `[1m]` suffix, model-specific rules, cached input limits and eligible beta or internal overrides. The final fallback is 200,000 tokens.

### Output tokens

The [Flash profile guide](FLASH-CACHE.md#credentials-and-profile-settings) lists the launcher defaults for output and thinking. Check `getModelMaxOutputTokens` in [context resolution](../src/utils/context.ts) and the active adapter for further model-specific limits. Other adapters can impose different caps.

### Flash request lifecycle

1. The [portable command](FLASH-CACHE.md) starts `fexor-launch.sh` on Unix and `windows/launch-deepseek.ps1` on Windows. The wrappers default to Refuseless Fast. The underlying launchers default to official DeepSeek when invoked directly.
2. `scripts/ensure-proxy.py` verifies protocol, upstream, duplicate suppression and repair version. Profiles use separate loopback ports. An older matching process on a default port can remain active while new clients use a verified alternate. Direct mode skips this process.
3. `utils/providerCapabilities.ts` recognizes the official hostnames and profile-marked loopback connections. `services/api/claude.ts` preserves the representation of earlier turns, sorts MCP tools within existing MCP slots and omits Anthropic cache markers on both profiles. Only official Flash enables deferred declarations and references by default.
4. `refuseless-anthropic-proxy.py` forwards native tools incrementally. Adjacent plain text can span SSE deltas and blocks. Metadata, thinking and native tool blocks separate text runs. JSON and streaming responses use the same DSML parser. Each response tracks incomplete markup independently of other requests.
   - If the upstream closes mid-upload with an early HTTP error (such as `413`, `429`, `502` or `503`), the proxy reads and returns that HTTP response instead of discarding it as a broken pipe. Confirmed pre-delivery send drops with no HTTP response retry once on a fresh connection; persistent pre-delivery and pre-connect failures return `502` with `x-should-retry: true`, while post-send resets and timeouts return `x-should-retry: false`.
   - A complete answer may be replayed with `x-fexor-replay: 1`. An incomplete repair releases current followers with the sanitized result and removes the entry before later callers can reuse it.
   - Repair does not initiate a new upstream request. [Local counters](FLASH-CACHE.md#diagnose-incomplete-tool-markup) distinguish converted calls from incomplete text runs.
5. `services/api/withRetry.ts` distinguishes failures before connection and explicit retry signals from ambiguous generation failures. Flash suppresses speculative replacement by default. Compatibility mode permits one unhinted initial HTTP 500 retry or one pre-content EOF replacement, subject to cancellation and dispatch checks. Other providers still have the dispatch guard.
6. On the Flash streaming path, final counters replace provisional values, including explicit zeroes. Terminal `message_stop` triggers accounting once. Local replays skip duplicate charges in the estimate. `utils/modelCost.ts` and `cost-tracker.ts` feed the `/cost` display.

`utils/flashActivity.ts` keeps counters in memory by purpose. `QueryEngine.ts` applies final zeroes to headless results and accounts for a completed Flash fallback without a streaming stop event. See [Flash cost accounting](FLASH-CACHE.md).

The separate `workflow` CLI path loads `services/workflows/command.ts` before interactive startup. `engine.ts` validates the staged plan and bounds worker starts. `store.ts` commits intent and completion in separate SQLite transactions under an exclusive owner lock. Map workers invoke the same compiled binary with the configured Flash defaults, tools disabled and session persistence off. See [workflow storage and recovery](WORKFLOWS.md).

The provider controls prefix reuse and billing. A completed response in local memory and a persisted provider prefix have separate lifetimes.

### Third-party fidelity

`services/api/effortSupport.ts` covers gateways that keep the beta but reject
effort: a 400/422 for `output_config.effort` or `effort-2025-11-24` triggers one
retry with both fields removed, and only a successful retry latches the model
for the rest of the process. Rejected `output_config.format` / `task_budget`
keys are not misclassified.

### Other adapters

The source tree includes adapters outside the two Flash wrappers. Inspect the transport selector and the matching adapter for supported effort levels, tool choices and image handling. Flash loopback tests cover the two named profiles only.

---

Maintained by **Profexor**.
