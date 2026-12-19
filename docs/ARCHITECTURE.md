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
    EP -->|api.deepseek.com / dashscope| THREEP["DeepSeek / Qwen<br/><sub>core Messages only</sub>"]
```

### Web search

- Anthropic, Vertex, and Foundry use the server-side `web_search_20250305` tool.
- Any endpoint on `api.deepseek.com` uses `POST /v1/tools/search` with the same bearer key. Results are ranked by `rerank_score`, authority, and date; URLs are canonicalized and deduped; domain filters apply as query operators and local host checks; a 10-minute LRU cache avoids repeat calls; 408/429/5xx responses retry three times with bounded backoff.
- Output is bounded to 8 results, 1,200 characters per detail, and 12,000 characters per search by default. The session budget is 200 searches with 100/hour refills; `CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION` and `CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR` override it.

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

The [portable launcher](FLASH-CACHE.md) defaults to Refuseless Fast and shares its profile options with Windows. The legacy launcher (`fexor-launch.sh`) has two profiles, both DeepSeek V4.1 Flash
with vision. `deepseek` (default) uses `deepseek-flash[1m]`, served by
V4.1-Flash 1214 since 2026-12-14, with haiku/subagents on `deepseek-flash`,
effort `max` and 64K output (384K through `DEEPSEEK_MAX_OUTPUT_TOKENS=384000`).
`refuseless` uses `deepseek-v4.1-flash-abliterated-fast` (fast tier) on every slot, effort
`high`, and 131,072 output. Both pin opus/sonnet/fable as well: DeepSeek serves
`claude-opus*` names with `deepseek-v4-pro`, which has no vision. Both compact at 786432. Client-side budgeting uses `CLAUDE_CODE_MAX_CONTEXT_TOKENS=1048576`
because this snapshot's native-1M table does not know DeepSeek.

### Third-party fidelity

Because DeepSeek/Qwen are classified `firstParty`, they would otherwise receive
Anthropic-specific fields. The launcher suppresses experimental betas and
interleaved thinking. Its DeepSeek Flash path permits `defer_loading` and
`tool_reference` with the full tool catalog unless explicitly disabled. The
provider adapter omits `cache_control` on recognized DeepSeek endpoints.
Provider-side cache hits are outside the scope of the offline tests.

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
