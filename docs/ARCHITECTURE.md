# Architecture

A map of how `fexor-code` is put together — the boot path, the compile-time
feature-flag system, the streaming agent loop, and how a request is routed and
sized per provider.

## Boot path

```mermaid
flowchart TD
    A["entrypoints/cli.tsx<br/><sub>argv · fast-paths (--version, daemon, bg, remote-control)</sub>"] --> B["main.tsx<br/><sub>config + auth resolution · migrations · tool/MCP/agent assembly · permission context · entry dispatch</sub>"]
    B --> C["setup.ts<br/><sub>node guard · UDS socket · hooks snapshot · worktree · prefetch · attribution/team-mem init</sub>"]
    C --> D["screens/REPL.tsx<br/><sub>Ink/React UI · message state · dialog focus · onSubmit → query</sub>"]
    D --> E["query.ts<br/><sub>streaming generator: assemble → compact → model → stream → tools → permission gate → loop</sub>"]
    E --> Q["QueryEngine.ts<br/><sub>SDK/headless wrapper · usage accounting</sub>"]
    style A fill:#111827,stroke:#8b5cf6,color:#fff
    style E fill:#1e1b4b,stroke:#8b5cf6,color:#fff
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

`feature('NAME')` is imported from `bun:bundle` — a **compile-time macro**. At
bundle time it is replaced with `true`/`false` based on the `--feature=NAME`
flags passed to `bun build`, and disabled branches are dead-code-eliminated.

```mermaid
flowchart LR
    SRC["src/*.ts<br/>feature('X') call sites"] --> B["scripts/build.ts"]
    B -->|defaultFeatures| S["./cli<br/>5 default flags"]
    B -->|fullExperimentalFeatures| D["./cli-dev<br/>49 flags"]
    B -->|"--feature=X"| C["custom"]
    style S fill:#064e3b,stroke:#22c55e,color:#fff
    style D fill:#3b0764,stroke:#8b5cf6,color:#fff
```

- The macro **must** appear as the direct condition of an `if`/ternary.
- An enabled flag whose gated `require()` targets a missing file breaks the
  build — this is the failure mode the reconstruction work resolves.
- Type-only imports (`import type { … }`) of missing modules are erased by Bun
  and do **not** break the build.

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

`fexor-code` always speaks Anthropic Messages internally. The **provider** is
decided only by `CLAUDE_CODE_USE_*` env vars (not by `ANTHROPIC_BASE_URL`), which
has important consequences for third-party endpoints.

```mermaid
flowchart TD
    REQ["request (Anthropic Messages)"] --> P{getAPIProvider}
    P -->|"CLAUDE_CODE_USE_OPENAI"| CODEX["codex-fetch-adapter<br/><sub>→ OpenAI Responses</sub>"]
    P -->|"CLAUDE_CODE_USE_NVIDIA"| NVIDIA["nvidia-chat-adapter<br/><sub>→ NVIDIA Chat Completions</sub>"]
    P -->|"bedrock / vertex / foundry"| CLOUD["cloud SDK"]
    P -->|"else (incl. 3P base URL)"| FP["'firstParty' path<br/><sub>native Anthropic body</sub>"]
    FP --> EP{base URL}
    EP -->|api.anthropic.com| ANT["Anthropic"]
    EP -->|direct provider| THREEP["DeepSeek / Refuseless / Qwen"]
    EP -->|launcher loopback| PROXY["Local repair and replay proxy"]
    PROXY -->|18788| RF["Refuseless Fast"]
    PROXY -->|18789| DS["Official DeepSeek Flash"]
```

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

Resolved in `utils/context.ts:getContextWindowForModel`, in precedence order:

1. `CLAUDE_CODE_MAX_CONTEXT_TOKENS` — **honored in external builds** (patched; was `ant`-only). Client-side budgeting value; never sent to a provider.
2. `[1m]` model-suffix → 1,000,000 (stripped from the model id before the wire).
3. GPT-5.4 special case → 1,050,000.
4. Known native 1M Claude models, including Claude Sonnet 5, Sonnet 4.6, Opus 4.6, and Opus 4.8 → 1,000,000 without a beta header.
5. Cached provider model capabilities, when available.
6. Otherwise → **200,000 default** for unknown models.

> Third-party 1M models (DeepSeek, Qwen) are unknown to the table and would
> default to 200K — so the launchers set `CLAUDE_CODE_MAX_CONTEXT_TOKENS` to the
> provider's true window (1,048,576 for DeepSeek-V4.1-Flash 1214, 1,000,000 for
> Qwen) instead of relying on `[1m]`, which would inject the Anthropic-only
> `context-1m` beta those endpoints reject.

### Output tokens

`getModelMaxOutputTokens` keys off the canonical model name; `CLAUDE_CODE_MAX_OUTPUT_TOKENS`
overrides up to the per-model upper limit. Claude Sonnet 5 is configured as
32K default / 128K upper, and Opus 4.7/4.8 were patched to 64K/128K
(previously capped at 32K).

The NVIDIA adapter performs a second provider-side clamp. Hosted GLM-5.2 uses a
16,384-token default and a 32,768-token maximum. DeepSeek V4-Pro, DeepSeek
V4-Flash, and MiniMax M3 are capped at 16,384. The two DeepSeek profiles send
`reasoning_effort=max`; MiniMax M3 sends
`chat_template_kwargs.thinking_mode=adaptive`, its strongest automatic mode.

### Flash request lifecycle

1. The [portable command](FLASH-CACHE.md) starts `fexor-launch.sh` on Unix and `windows/launch-deepseek.ps1` on Windows. The wrappers default to Refuseless Fast. The underlying launchers default to official DeepSeek when invoked directly.
2. `scripts/ensure-proxy.py` verifies protocol, upstream and duplicate suppression. The two loopback ports keep profile responses separate. Direct mode skips this process.
3. `utils/providerCapabilities.ts` recognizes the official hostnames and profile-marked loopback connections. `services/api/claude.ts` preserves the representation of earlier turns, sorts MCP tools within existing MCP slots and omits Anthropic cache markers on both profiles. Only official Flash enables deferred declarations and references by default.
4. `refuseless-anthropic-proxy.py` forwards native tool blocks incrementally, buffers text for DSML conversion and validates completion before publishing a replay. It coalesces identical requests in memory. A replay carries `x-fexor-replay: 1`. Failed owners release waiting callers.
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

### GPT/Codex

The adapter targets the Codex Responses backend (OAuth-only), maps `max` effort →
`xhigh` (gpt-5.4/5.5), and reconstructs streamed tool-call deltas. Known gaps:
tool-result images are dropped, and a specific tool can't be force-selected
(`tool_choice` degrades to `auto`).

---

Maintained by **Profexor**.
