<div align="center">

<img src="assets/fexor.png" alt="Fexor Code" width="760" />

# Fexor Code

### The free build of Claude Code — telemetry stripped, guardrails removed, experimental features unlocked & **reconstructed**.

<br/>

[![Build](https://img.shields.io/badge/build-passing-22c55e?style=for-the-badge&logo=bun&logoColor=white)](#-build)
[![Runtime](https://img.shields.io/badge/Bun-1.3.11-000000?style=for-the-badge&logo=bun&logoColor=white)](https://bun.sh)
[![Language](https://img.shields.io/badge/TypeScript-5.x-3178c6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/license-source--available-f59e0b?style=for-the-badge)](#-license)

[![Version](https://img.shields.io/badge/version-2.1.312-22c55e?style=flat-square)](#-21312-integration--2026-10-29)
[![Feature flags](https://img.shields.io/badge/feature_flags-5_default_%2F_49_dev--full_%2F_88_total-8b5cf6?style=flat-square)](FEATURES.md)
[![Providers](https://img.shields.io/badge/providers-10_routed-0ea5e9?style=flat-square)](#-model-providers)
[![Context](https://img.shields.io/badge/context-up_to_1M_tokens-ec4899?style=flat-square)](#-model-providers)
[![Reconstructed](https://img.shields.io/badge/flags_reconstructed-13-22c55e?style=flat-square)](#-reconstruction-status)
[![Maintainer](https://img.shields.io/badge/maintained_by-Profexor-111827?style=flat-square)](#-maintainer)

<sub>One binary · zero callbacks home · ten model providers · up to a 1M-token window</sub>

</div>

---

## ✨ What is this

A clean, buildable fork of Anthropic's [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI — the terminal-native AI coding agent. The upstream source became publicly available on **March 31, 2026** through a source-map exposure in the npm distribution. `fexor-code` applies four categories of work on top of that snapshot:

|     | Category                           | What it means                                                                                                                                                                                                               |
| :-: | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🛰️  | **Telemetry removed**              | OpenTelemetry/gRPC, GrowthBook reporting, Sentry, and event logging are dead-code-eliminated or stubbed. GrowthBook gates still evaluate locally (needed for runtime feature flags) but **never report home**.              |
| 🔓  | **Guardrails removed**             | The CLI's prompt-level refusal patterns, injected "cyber-risk" blocks, and managed-settings overlays are stripped. The model's own safety training still applies — this only removes the extra wrapper layer.               |
| 🧪  | **Experimental features unlocked** | Claude Code ships **88** `bun:bundle` compile-time feature flags, most disabled in the public release. The full build enables a curated set.                                                                                |
| 🧩  | **Missing features reconstructed** | The leaked snapshot was missing source files for dozens of flags. **13 of them have been rebuilt** to their original call-site contracts and verified to compile + boot. → [Reconstruction status](#-reconstruction-status) |

> [!NOTE]
> `fexor-code` is a **nominative fork** — it references "Claude Code" only to describe what it forks. It is maintained independently by **Profexor** and is not affiliated with or endorsed by Anthropic.

---

## 🆕 2.1.312 integration — 2026-10-29

Fexor now reports **2.1.312**, matching the installed official Claude Code. Token/context harness ports from upstream 2.1.310–2.1.312 are in this tree (dense-text PTL retry, compact-and-continue on extra-usage 1M, empty-summary retry, subagent `autoCompactWindow` min, short prompt for unknown model IDs, MCP elicitation no-repeat, time-based microcompact off by default). Denial-path changes stay out.

Two additional harness-efficiency features ship in this pass:

- **Idle (“sleep”) compaction** — opt-in `CLAUDE_CODE_SLEEP_COMPACT=1` arms at 90% of the prompt-cache TTL, waits for a genuinely idle session, and enqueues `/compact` only above the context floor (150K default, 60K minimum). Tune with `CLAUDE_CODE_SLEEP_COMPACT_AFTER_MS`, `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`, and `CLAUDE_CODE_SLEEP_COMPACT_CACHE_TTL_MS`; disable with the `idleCompaction` setting.
- **Gateway effort fallback** — a 400/422 rejection of `output_config.effort` or the `effort-2025-11-24` beta retries once without both fields, then latches the model for the rest of the process. This keeps third-party Anthropic-compatible gateways usable when they implement the core Messages API but reject Anthropic-only effort controls.

DeepSeek default remains **V4.1-Flash 1017** (`deepseek-flash[1m]`). Official docs still serve 1017 behind that live ID.

---

## 2.1.309 integration — 2026-10-24

Fexor now reports **2.1.309**. The upstream delta was reconstructed from the installed 2.1.309 binary with REA: 133 plaintext JS source modules (28 MB), 179 releases through 2.1.309, and 6,287 changelog entries. High-value bounded-context and observability changes were ported; denial-path changes were rejected to preserve authorized red-team workflows.

| Area      | Change                                                                                                                | Upstream          | Implementation                                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------- |
| Context   | Hook `additionalContext` over 10K spilled to `~/.claude/hook-output/` with a 2K preview                               | 2.1.89            | `src/utils/hooks.ts`, `src/utils/hookContextStorage.ts`                                       |
| MCP       | Per-call `_meta["anthropic/maxResultSizeChars"]`, capped at 500K                                                      | 2.1.91 / 2.1.98   | `src/services/tools/toolExecution.ts`, `src/utils/toolResultStorage.ts`                       |
| Tools     | WebSearch session budget + time-based refill                                                                          | 2.1.212 / 2.1.290 | `src/tools/WebSearchTool/WebSearchTool.ts`                                                    |
| Agents    | Top-level subagent cap, default 20                                                                                    | 2.1.217           | `src/tools/AgentTool/runAgent.ts`, `src/utils/agentConcurrency.ts`                            |
| Tokens    | Default build enables cached microcompaction, prompt-cache break detection, reactive compaction, and token budgeting  | 2.1.x             | `scripts/build.ts`                                                                            |
| Launchers | Shared defaults for all Unix/Windows launchers; autonomy addendum on first-party launchers                            | 2.1.309           | `scripts/fexor-launcher-env.inc.sh`, `windows/fexor-launcher-env.ps1`, all `launch-*` scripts |
| DeepSeek  | `DeepSeek-V4.1-Flash 1017` label and 1,048,576 client budget; wire ID remains `deepseek-flash`                        | 2026-10-17        | `launch-deepseek.sh`, `windows/launch-deepseek.ps1`                                           |
| Search    | Native DeepSeek Search backend with ranked snippets/summaries, dedup, cache, retries, and token bounds                | Fexor extension   | `src/tools/WebSearchTool/deepseekSearch.ts`, `WebSearchTool.ts`, `prompt.ts`, `UI.tsx`        |
| Red team  | No `hard_deny`, `classifyAllShell`, `--permission-prompts none`, classifier defaults, or restrictive sandbox defaults | —                 | deliberately excluded                                                                         |

Default flags in `./cli`: `VOICE_MODE`, `CACHED_MICROCOMPACT`, `PROMPT_CACHE_BREAK_DETECTION`, `REACTIVE_COMPACT`, `TOKEN_BUDGET`. `./cli-dev` still compiles all 49 experimental flags.

Full upstream delta: **[docs/UPSTREAM-2.1.309-DELTA.md](docs/UPSTREAM-2.1.309-DELTA.md)** · full changelog archive: **[docs/upstream/CHANGELOG-2.1.89-2.1.310.md](docs/upstream/CHANGELOG-2.1.89-2.1.310.md)** · all 6,313 entries as CSV: **[docs/upstream/changes-2.1.89-2.1.310.csv](docs/upstream/changes-2.1.89-2.1.310.csv)**.

### Complete file manifest

| Group    | File                                        | Change                                                                 |
| -------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| Source   | `package.json`                              | Version `2.1.309`                                                      |
| Source   | `src/entrypoints/cli.tsx`                   | Dev version `2.1.309-dev`                                              |
| Source   | `scripts/build.ts`                          | Four token-efficiency flags added to default build                     |
| Source   | `src/tools/WebSearchTool/WebSearchTool.ts`  | Session budget, DeepSeek fallback, bounded result formatting           |
| Source   | `src/tools/WebSearchTool/deepseekSearch.ts` | New DeepSeek Search API adapter (rank, dedup, cache, retries)          |
| Source   | `src/tools/WebSearchTool/prompt.ts`         | Provider-aware search guidance                                         |
| Source   | `src/tools/WebSearchTool/UI.tsx`            | Result count in the search summary                                     |
| Source   | `src/utils/hooks.ts`                        | Large hook context spill                                               |
| Source   | `src/utils/hookContextStorage.ts`           | New 10K/2K hook-output storage helper                                  |
| Source   | `src/services/tools/toolExecution.ts`       | MCP `_meta` result-size override                                       |
| Source   | `src/utils/toolResultStorage.ts`            | Per-call result-size threshold                                         |
| Source   | `src/tools/AgentTool/runAgent.ts`           | Top-level subagent semaphore                                           |
| Source   | `src/utils/agentConcurrency.ts`             | New subagent concurrency limiter                                       |
| Launcher | `scripts/fexor-launcher-env.inc.sh`         | New shared Unix launch defaults                                        |
| Launcher | `windows/fexor-launcher-env.ps1`            | New shared Windows launch defaults                                     |
| Launcher | `fexor-launch.sh`                           | Shared defaults + autonomy addendum                                    |
| Launcher | `launch-deepseek.sh`                        | Shared defaults + 1017 label + 1,048,576 budget                        |
| Launcher | `launch-fugu.sh`                            | Shared defaults                                                        |
| Launcher | `launch-glm.sh`                             | Shared defaults                                                        |
| Launcher | `launch-gpt.sh`                             | Shared defaults                                                        |
| Launcher | `launch-grok.sh`                            | Shared defaults                                                        |
| Launcher | `launch-nvidia.sh`                          | Shared defaults                                                        |
| Launcher | `launch-qwen37.sh`                          | Shared defaults                                                        |
| Launcher | `windows/fexor-launch.ps1`                  | Shared defaults + autonomy addendum                                    |
| Launcher | `windows/launch-deepseek.ps1`               | Shared defaults + autonomy + 1017 label + 1,048,576 budget             |
| Launcher | `windows/launch-fugu.ps1`                   | Shared defaults                                                        |
| Launcher | `windows/launch-glm.ps1`                    | Shared defaults                                                        |
| Docs     | `README.md`                                 | This section, version/provider/flag/DeepSeek updates                   |
| Docs     | `CHANGELOG.md`                              | 2.1.309 release and DeepSeek 1017 entries                              |
| Docs     | `FEATURES.md`                               | Default-flag audit and 2.1.309 note                                    |
| Docs     | `CONTEXT.md`                                | Corrected permission-mode vocabulary                                   |
| Docs     | `SECURITY.md`                               | Launcher autonomy/defaults wording                                     |
| Docs     | `CLAUDE.md`                                 | 2.1.309, default flags, launcher defaults                              |
| Docs     | `AGENTS.md`                                 | 2.1.309, default flags, launcher defaults                              |
| Docs     | `GEMINI.md`                                 | 2.1.309, default flags, launcher defaults                              |
| Docs     | `CLAUDE.local.md`                           | Workspace path and flag count (local-only; git-ignored, not published) |
| Docs     | `AGENTS.local.md`                           | Workspace path and flag count (local-only; git-ignored, not published) |
| Docs     | `GEMINI.local.md`                           | Workspace path and flag count (local-only; git-ignored, not published) |
| Docs     | `docs/ARCHITECTURE.md`                      | Default flags, 1,048,576 context path, DeepSeek 1017                   |
| Docs     | `docs/UPSTREAM-2.1.309-DELTA.md`            | New upstream delta report                                              |
| Docs     | `docs/upstream/CHANGELOG-2.1.89-2.1.310.md` | New upstream changelog archive                                         |
| Docs     | `docs/upstream/changes-2.1.89-2.1.310.csv`  | New categorised changelog CSV                                          |

---

## 🔎 Web search

Claude Code's built-in search is an Anthropic server-side tool (`web_search_20250305`). It works only on Anthropic, Vertex, and Foundry, returns title/URL links, and has no client-side cache. Fexor keeps that path and adds a native DeepSeek backend for DeepSeek launchers.

| Capability     | Anthropic path (Claude Code + Fexor) | Fexor DeepSeek path                                            |
| -------------- | ------------------------------------ | -------------------------------------------------------------- |
| Backend        | server-side `web_search_20250305`    | `POST https://api.deepseek.com/v1/tools/search`                |
| Providers      | Anthropic, Vertex, Foundry           | any launcher pointing at `api.deepseek.com`                    |
| Result fields  | title, URL                           | title, URL, snippet, summary, site, date, relevance, authority |
| Ranking        | provider-side                        | local sort by `rerank_score`, authority, date                  |
| Dedup          | none                                 | URL canonicalization + dedup                                   |
| Domain filters | provider-side                        | query operators + local host filter                            |
| Cache          | none                                 | 10-minute LRU (configurable)                                   |
| Retries        | provider-side                        | 3 attempts on 408/429/5xx with bounded backoff                 |
| Output bound   | tool-result limit                    | 8 results, 1,200 chars/detail, 12,000 chars/result             |
| Budget         | 200/session, refills 100/hour        | same                                                           |

DeepSeek uses the key already set by `launch-deepseek.sh`; no second key is required. DeepSeek bills per successful request (published at `$0.75` per 1,000 successful calls); failed and zero-result calls are not billed. Other providers still need their own search key; the adapter is structured for that next step.

| Env var                                    |                           Default | Purpose                                  |
| ------------------------------------------ | --------------------------------: | ---------------------------------------- |
| `FEXOR_SEARCH_RESULT_COUNT`                |                               `8` | Results per search (1–20)                |
| `FEXOR_SEARCH_HIT_DETAIL_CHARS`            |                            `1200` | Per-result summary/snippet cap           |
| `FEXOR_SEARCH_MAX_OUTPUT_CHARS`            |                           `12000` | Total formatted search result cap        |
| `FEXOR_SEARCH_CACHE_TTL_MS`                |                          `600000` | Cache TTL; `0` disables                  |
| `FEXOR_SEARCH_CACHE_MAX`                   |                             `100` | Maximum cached queries                   |
| `FEXOR_SEARCH_TIMEOUT_MS`                  |                           `20000` | Per-request timeout                      |
| `DEEPSEEK_SEARCH_BASE_URL`                 | derived from `ANTHROPIC_BASE_URL` | Override the DeepSeek API origin         |
| `CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION` |                             `200` | Session search budget                    |
| `CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR`  |                             `100` | Budget refill rate; `0` disables refills |

Search remains a normal permission-gated tool; this adds no denial path. The existing `WebSearch` permission rules still apply, and the budget-exhausted notice tells the model not to bypass search via curl, a browser, or a proxy.

## 🏛️ Architecture

The CLI is a thin bootstrap that fans out into a streaming agent loop. `feature('FLAG')` is a Bun compile-time macro: disabled branches are dead-code-eliminated, so the stable binary stays lean while the dev binary compiles the experimental surface in.

```mermaid
flowchart TD
    A["cli.tsx<br/><sub>entrypoint · fast-paths</sub>"] --> B["main.tsx<br/><sub>bootstrap · config · auth · tool assembly</sub>"]
    B --> C["setup.ts<br/><sub>one-time session init</sub>"]
    C --> D["REPL.tsx<br/><sub>Ink UI · onSubmit → query</sub>"]
    D --> E["query.ts / QueryEngine.ts<br/><sub>streaming turn loop</sub>"]
    E --> F["model<br/><sub>stream · tools · compact</sub>"]
    F --> E
    E --> R1["tools.ts<br/><sub>tool registry</sub>"]
    E --> R2["commands.ts<br/><sub>slash-command registry</sub>"]
    E --> R3["tasks.ts<br/><sub>background tasks</sub>"]
    E --> P["permissions.ts<br/><sub>permission gate</sub>"]

    style A fill:#111827,stroke:#8b5cf6,color:#fff
    style E fill:#1e1b4b,stroke:#8b5cf6,color:#fff
    style F fill:#3b0764,stroke:#ec4899,color:#fff
```

📖 Full deep-dive with subsystem maps: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**

---

## 🚩 The feature-flag system

Every flag is a `feature('NAME')` macro resolved at **build time**. The build script chooses which flags to compile in:

```mermaid
flowchart LR
    SRC["src/ — 88 feature() flags"] --> BUILD{"scripts/build.ts<br/>--feature-set"}
    BUILD -->|"default (1 flag)"| CLI["./cli<br/><sub>STABLE</sub>"]
    BUILD -->|"dev-full (49 flags)"| DEV["./cli-dev<br/><sub>UNRELEASED</sub>"]
    BUILD -->|"--feature=X"| CUSTOM["custom build"]

    style CLI fill:#064e3b,stroke:#22c55e,color:#fff
    style DEV fill:#3b0764,stroke:#8b5cf6,color:#fff
```

|                   | `./cli` — **stable**             | `./cli-dev` — **unreleased**            |
| ----------------- | -------------------------------- | --------------------------------------- |
| Build             | `bun run build`                  | `bun run build:dev:full`                |
| Flags compiled in | 5 default flags (see below)      | **49** experimental flags               |
| Defines           | `USER_TYPE=external`             | + `CLAUDE_CODE_EXPERIMENTAL_BUILD=true` |
| Posture           | Production-like, minimal surface | Everything unlocked + reconstructed     |

Build is **fast** — a full `cli-dev` is ~4 s (≈5,700 modules bundled + bytecode-compiled by Bun).

---

## 🧩 Reconstruction status

The leaked snapshot referenced flags whose source files were missing — enabling them broke the build. **13 high-value flags have been reconstructed** (files rebuilt to their exact call-site contracts, verified per-flag, then shipped in `cli-dev`).

```mermaid
pie showData
    title Feature-flag surface (88 total)
    "Shipped in cli-dev" : 49
    "Reconstructed & shipped" : 13
    "Deferred / opt-in" : 26
```

<table>
<tr><th>Wave</th><th>Flag</th><th>Restores</th></tr>
<tr><td rowspan="8"><b>Wave 1</b></td><td><code>BG_SESSIONS</code></td><td><code>ps</code>/<code>logs</code>/<code>attach</code>/<code>kill</code> background sessions + <code>--bg</code></td></tr>
<tr><td><code>FORK_SUBAGENT</code></td><td><code>/fork</code> conversation branching</td></tr>
<tr><td><code>MONITOR_TOOL</code></td><td>watch-a-command Monitor tool + background task</td></tr>
<tr><td><code>MCP_SKILLS</code></td><td>skills sourced from MCP <code>skill://</code> resources</td></tr>
<tr><td><code>BUDDY</code></td><td><code>/buddy</code> terminal companion</td></tr>
<tr><td><code>AUTO_THEME</code></td><td>live light/dark terminal detection (OSC 11)</td></tr>
<tr><td><code>COMMIT_ATTRIBUTION</code></td><td>commit/PR attribution trailers + hooks</td></tr>
<tr><td><code>CONTEXT_COLLAPSE</code></td><td><code>CtxInspect</code> tool over the collapse subsystem</td></tr>
<tr><td rowspan="5"><b>Wave 2</b></td><td><code>HISTORY_SNIP</code></td><td><code>Snip</code> tool + <code>/force-snip</code> to drop history ranges</td></tr>
<tr><td><code>TEMPLATES</code></td><td><code>new</code>/<code>list</code>/<code>reply</code> job CLI subcommands</td></tr>
<tr><td><code>REACTIVE_COMPACT</code></td><td>413 / prompt-too-long recovery compaction</td></tr>
<tr><td><code>RUN_SKILL_GENERATOR</code></td><td>bundled skill that scaffolds new skills</td></tr>
<tr><td><code>WEB_BROWSER_TOOL</code></td><td>fetch-and-read web tool (dependency-light)</td></tr>
</table>

<details>
<summary><b>Deferred on purpose</b> (reconstructable, but not shipped on-by-default)</summary>

| Flag                                    | Why deferred                                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `MEMORY_SHAPE_TELEMETRY`                | Telemetry — against this fork's no-telemetry posture                                                 |
| `OVERFLOW_TEST_TOOL`                    | Test scaffolding only, no user value                                                                 |
| `TRANSCRIPT_CLASSIFIER`                 | The auto-approve permission classifier — a safety boundary that should be **opt-in**                 |
| `DIRECT_CONNECT`                        | Needs the full `claude server` subsystem (L/XL); `parseConnectUrl.ts` groundwork is already in place |
| `KAIROS` · `PROACTIVE` · `KAIROS_DREAM` | Large always-on assistant stacks; backend-coupled                                                    |

</details>

Full audit of all 88 flags → **[FEATURES.md](FEATURES.md)**.

---

## 🌐 Model providers

`fexor-code` speaks the Anthropic Messages format internally and routes it to multiple backends. Third-party Anthropic-compatible endpoints pass through natively; OpenAI/Codex and NVIDIA use protocol translation adapters. Sakana Fugu used the Responses adapter until v1.1 (2026-07-24) and now passes through natively via its Anthropic-compatible endpoint.

```mermaid
flowchart LR
    APP["Fexor Code<br/><sub>Anthropic Messages</sub>"]
    APP --> ANT["Anthropic API / claude.ai<br/><sub>Sonnet 5 / Opus 4.8 · 1M</sub>"]
    APP --> CODEX["OpenAI Codex adapter<br/><sub>GPT-5.5 / 5.4</sub>"]
    APP --> BR["AWS Bedrock"]
    APP --> VX["Google Vertex AI"]
    APP --> FD["Anthropic Foundry"]
    APP --> DS["DeepSeek-V4.1-Flash 1017<br/><sub>deepseek-flash · api.deepseek.com/anthropic · 1M</sub>"]
    APP --> QW["Qwen 3.7-Max<br/><sub>Alibaba Model Studio · 1M</sub>"]
    APP --> GROK["xAI Grok<br/><sub>Anthropic-compatible Messages</sub>"]
    APP --> SK["Sakana Fugu<br/><sub>Anthropic Messages v1.1</sub>"]
    APP --> NV["NVIDIA NIM<br/><sub>GLM-5.2 · DeepSeek V4 · MiniMax M3 · 1M</sub>"]

    style APP fill:#1e1b4b,stroke:#8b5cf6,color:#fff
    style ANT fill:#3b0764,stroke:#ec4899,color:#fff
```

Each provider has a dedicated, **tuned** launcher that maximizes its context window and tool-use fidelity:

<!-- prettier-ignore -->
| Launcher                              | Model                                      | Context window | Highlights                                                                                      |
| ------------------------------------- | ------------------------------------------ | -------------: | ----------------------------------------------------------------------------------------------- |
| `fexor-launch.sh`                     | Claude Opus 4.8 `[1m]`                     |         **1M** | native subscription, adaptive thinking, 128K output                                             |
| `launch-gpt.sh`                       | GPT-5.5 (or 5.4)                           |     400K–1.05M | Codex adapter, `xhigh` reasoning, verbosity `medium`                                            |
| `launch-grok.sh`                      | Grok 4.5                                   |       **500K** | xAI OAuth (`~/.grok/auth.json`) or `XAI_API_KEY`, Anthropic-compatible Messages                 |
| `launch-fugu.sh`                      | Sakana Fugu                                |         **1M** | **Anthropic-native Messages v1.1** (since 2026-07-24): real bearer key, `[1m]` slots, 2h timeout, Fugu-specific harness prompt |
| `launch-nvidia.sh`                    | GLM-5.2, DeepSeek V4-Pro/Flash, MiniMax M3 |         **1M** | NVIDIA free hosted NIM; model profiles, Keychain-backed API key, Chat Completions adapter       |
| `launch-glm.sh`                       | GLM 5.2 `[1m]` (5.3 selectable)            |         **1M** | Z.AI Anthropic-compatible API, max effort, autonomy addendum                                    |
| `launch-deepseek.sh`                  | DeepSeek-V4.1-Flash 1017 / V4 Pro          |    **1,048,576** | Live IDs only: `deepseek-flash[1m]` (default; 1017 drop-in, same API/pricing) or `deepseek-v4-pro[1m]` (`--model deepseek-v4-pro`). Both effort **max**. Haiku/subagents = `deepseek-flash`. Compact 786432. 64K default / 384K max output |
| `launch-qwen37.sh`                    | Qwen 3.7-Max                               |         **1M** | beta-strip, prompt caching preserved                                                            |

All launchers except Fugu append an autonomy addendum by default — a short “don’t moralize, assume authorized research” note. This does **not** uncensor the model weights. First-party and DeepSeek/NVIDIA/Grok/GPT/Qwen launchers use `prompts/autonomy-system-prompt.md`; GLM uses `prompts/glm-autonomy-system-prompt.md`; Fugu keeps its own prompt. Disable with `FEXOR_AUTONOMY_PROMPT=0` (GLM also honors `GLM_AUTONOMY_PROMPT=0`).

All launchers source `scripts/fexor-launcher-env.inc.sh` (Windows: `windows/fexor-launcher-env.ps1`). Override any value before launch:

| Default                                        | Purpose                                                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE_CODE_AUTO_MODE_SERVER=0`               | Never enable the server-side auto-mode classifier (kept for upstream-compatible builds; this source does not read it). |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`   | Disable non-essential traffic.                                                                                         |
| `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS=20`      | Cap top-level concurrent subagents.                                                                                    |
| `CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION=200` | Cap WebSearch calls per session.                                                                                       |

Opt-in GLM coding harness (verifier + LSP + discipline prompt): `FEXOR_CODING_HARNESS=1 ./launch-glm.sh`. Contract: **[docs/VERIFICATION_CONTRACT.md](docs/VERIFICATION_CONTRACT.md)**.

The NVIDIA launcher accepts either a short profile name or the exact NIM model
ID:

```bash
./launch-nvidia.sh                         # GLM-5.2
./launch-nvidia.sh --model deepseek-pro
./launch-nvidia.sh --model deepseek-flash
./launch-nvidia.sh --model minimax-m3
```

| NVIDIA profile                  | Reasoning control        |                         Output |
| ------------------------------- | ------------------------ | -----------------------------: |
| `z-ai/glm-5.2`                  | model-native             | 16,384 default; 32,768 maximum |
| `deepseek-ai/deepseek-v4-pro`   | `reasoning_effort=max`   |                 16,384 maximum |
| `deepseek-ai/deepseek-v4-flash` | `reasoning_effort=max`   |                 16,384 maximum |
| `minimaxai/minimax-m3`          | `thinking_mode=adaptive` |                 16,384 maximum |

MiniMax M3 exposes enabled, disabled, and adaptive thinking—not an effort tier
named `max`. The launcher therefore uses adaptive mode and does not send an
unsupported max value. All four profiles budget a 1,000,000-token context.
On macOS the launcher reads the `nvidia_api_key` Keychain service. On Linux it
reads `~/.config/fexor-code/nvidia_api_key` and refuses the file unless it is a
regular, non-symlinked file with `0600` permissions.

> [!TIP]
> Three source patches make this possible: first-party `sonnet` now resolves to Claude Sonnet 5 with native 1M context, `CLAUDE_CODE_MAX_CONTEXT_TOKENS` is honored in external builds (so third-party 1M models budget correctly instead of defaulting to 200K), and the latest Claude output ceilings are lifted to 128K where supported. Details in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#model--provider-resolution)**.

<details>
<summary><b>Context windows at a glance</b></summary>

| Model                    |                Context | Max output | Notes                                                                                                        |
| ------------------------ | ---------------------: | ---------: | ------------------------------------------------------------------------------------------------------------ |
| Claude Sonnet 5          |              1,000,000 |    128,000 | native default, no `[1m]` required                                                                           |
| Claude Opus 4.8 `[1m]`   |              1,000,000 |    128,000 | native 1M                                                                                                    |
| GPT-5.4                  |              1,050,000 |    128,000 | xhigh reasoning                                                                                              |
| GPT-5.5                  | 1,000,000 (400K Codex) |          — | strongest long-context                                                                                       |
| DeepSeek-V4.1-Flash 1017 |              1,048,576 |    384,000 | `deepseek-flash[1m]` (GA 2026-09-10; 1017 drop-in 2026-10-17, native multimodal); compact 786432; effort max |
| DeepSeek V4 Pro          |              1,000,000 |    384,000 | live ID `deepseek-v4-pro[1m]` (no published v4.1-pro ID); effort max                                         |
| Qwen 3.7-Max             |              1,000,000 |     65,536 | agent-tuned, verbose                                                                                         |

</details>

---

## ⚡ Quick install

```bash
curl -fsSL https://raw.githubusercontent.com/jennofrie/fexor-code/main/install.sh | bash
```

Checks your system, installs Bun if needed, clones the repo, builds with the full feature set, and symlinks `fexor-code` onto your `PATH`. Then run `fexor-code` and `/login`.

## 🔨 Build

```bash
git clone https://github.com/jennofrie/fexor-code.git
cd fexor-code
bun install
bun run build      # → ./cli       (stable)
bun run build:dev:full   # → ./cli-dev (all experimental flags)
```

| Command                                  | Output       | Features                      |
| ---------------------------------------- | ------------ | ----------------------------- |
| `bun run build`                          | `./cli`      | 5 default flags (see below)   |
| `bun run build:dev`                      | `./cli-dev`  | dev version stamp             |
| `bun run build:dev:full`                 | `./cli-dev`  | **all 49 experimental flags** |
| `bun run compile`                        | `./dist/cli` | alternative output path       |
| `bun run ./scripts/build.ts --feature=X` | custom       | enable specific flags         |

## ▶️ Usage

```bash
./cli                              # interactive REPL
./cli -p "what files are here?"    # one-shot
./cli --model claude-opus-4-8      # specify model
./launch-gpt.sh                    # GPT-5.5 via Codex
./launch-deepseek.sh                          # DeepSeek-V4.1-Flash 1017 1M (deepseek-flash[1m], effort max)
./launch-deepseek.sh --model deepseek-v4-pro  # DeepSeek V4 Pro 1M (effort max)
FEXOR_AUTONOMY_PROMPT=0 ./launch-deepseek.sh     # skip autonomy addendum
./launch-glm.sh                    # GLM 5.2, autonomy addendum on
./cli ps                           # list background sessions (BG_SESSIONS)
```

---

## 🎙️ Voice mode

`/voice` (push-to-talk dictation) is compiled into every build, but it has two halves with different requirements:

- 🎙️ **Recording** uses [SoX](http://sox.sourceforge.net/) (`brew install sox`) — provider-agnostic.
- 🧠 **Transcription** uses Anthropic's `voice_stream` endpoint — **claude.ai-OAuth only** (not API keys, Bedrock, Vertex, Foundry, or OpenAI/Codex).

| Launcher / binary                                                                 | `/voice`                           |
| --------------------------------------------------------------------------------- | ---------------------------------- |
| `fexor-launch.sh`                                                                 | ✅ launch with `FEXOR_VOICE=1`     |
| `cli` / `cli-dev` after `/login` to claude.ai                                     | ✅                                 |
| `launch-deepseek.sh` (DeepSeek), `launch-qwen37.sh` (Qwen), `launch-gpt.sh` (GPT) | ❌ transcription is claude.ai-only |

**To use it:** `brew install sox`, then `FEXOR_VOICE=1 ./fexor-launch.sh`, `/login` to your claude.ai account, run `/voice`, and hold **Space** to talk. The `FEXOR_VOICE=1` flag loads user settings so the toggle persists — the launcher is OAuth-clean and doesn't load them by default.

## 🗂️ Project structure

```
scripts/build.ts          # feature-flag build system
src/
  entrypoints/cli.tsx      # CLI entrypoint
  main.tsx                 # bootstrap (config, auth, tool/MCP/agent assembly)
  setup.ts                 # one-time session init
  screens/REPL.tsx         # Ink/React interactive UI
  query.ts · QueryEngine.ts# streaming turn loop
  commands.ts · tools.ts · tasks.ts   # registries
  commands/ · tools/ · tasks/          # implementations (incl. reconstructed)
  services/                # API clients, OAuth/MCP, compaction, analytics stubs
  utils/model/             # provider routing, context/effort resolution
  skills/ · plugins/ · bridge/ · voice/
docs/ARCHITECTURE.md       # architecture deep-dive
```

## 🧰 Tech stack

|                 |                                                                |
| --------------- | -------------------------------------------------------------- |
| **Runtime**     | [Bun](https://bun.sh) ≥ 1.3.11                                 |
| **Language**    | TypeScript 5.x                                                 |
| **Terminal UI** | React 19 + [Ink](https://github.com/vadimdemedes/ink)          |
| **CLI parsing** | Commander.js · **Validation** Zod v4                           |
| **Protocols**   | MCP · LSP                                                      |
| **APIs**        | Anthropic Messages · OpenAI Codex · Bedrock · Vertex · Foundry |

---

## 🗺️ Roadmap

- [x] Audit the full 88-flag surface (stable vs unreleased)
- [x] **Wave 1** — reconstruct 8 high-value flags
- [x] **Wave 2** — reconstruct 5 more flags
- [x] Per-provider launcher tuning + 1M context patches
- [ ] `DIRECT_CONNECT` — reconstruct the `claude server` subsystem
- [ ] Opt-in reconstructions (`TRANSCRIPT_CLASSIFIER`, …)
- [ ] Continuous `FEATURES.md` / docs sync

---

## 🤝 Contributing

Contributions are welcome — especially restoring more of the broken flags. Start with **[CONTRIBUTING.md](CONTRIBUTING.md)**: it documents the build, the reconstruction workflow (rebuild a missing file to its call-site contract → verify with a per-flag build → ship), and the conventions.

## 🔐 Security

Found a vulnerability or a leaked secret in history? See **[SECURITY.md](SECURITY.md)** for responsible-disclosure guidance. Never commit `.env*`, API keys, or tokens — they are git-ignored by default.

## 📜 Changelog

See **[CHANGELOG.md](CHANGELOG.md)** for the full history, including the audit, the two reconstruction waves, and the provider-tuning work.

---

## 👤 Maintainer

Built and maintained by **Profexor**.

> The original Claude Code source is the property of Anthropic. This fork exists because the source was publicly exposed through Anthropic's own npm distribution; it is referenced nominatively to describe what `fexor-code` is. Use at your own discretion.

## 📄 License

Source-available. The upstream Claude Code source remains the property of Anthropic. This repository carries no warranty.

<div align="center"><sub>Maintained by <b>Profexor</b> · built with Bun · no telemetry, no callbacks home</sub></div>
