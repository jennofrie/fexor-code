# Changelog

The Fexor package version is `2.1.312`. Development builds also include a date and Git revision. See the [README](README.md) for current commands and the [profile guide](docs/FLASH-CACHE.md) for current defaults.

## 2026-12-23

### Proxy upload-error recovery

- Recover early upstream HTTP error responses (such as `413`, `429`, `502` or `503`) when the upstream closes a connection mid-upload instead of discarding them as `502 proxy: <urlopen error [Errno 32] Broken pipe>`.
- Retry confirmed pre-delivery send drops (`BrokenPipeError`, `ConnectionResetError`, `ConnectionAbortedError`, `ssl.SSLEOFError` before the request finishes writing with no HTTP response) at most once on a fresh connection, never after the full request has been sent.
- Emit `x-should-retry: true` on persistent pre-delivery and pre-connect (`ConnectionRefusedError`, DNS) `502` responses so Flash `uncertainGeneration()` retry policy honors them, while keeping post-send resets and timeouts strictly `x-should-retry: false`.
- Expose `upload_recovery: true` on `/health`, close `HTTPError` streams deterministically, and add four regression tests covering early response recovery, single pre-delivery retry, retryable pre-connect signaling and non-retryable post-send resets (32 proxy tests total, verified on macOS alongside cache, wire, launcher and compiled loopback suites).

## 2026-12-20

### Flash response repair

- Recover complete DSML across adjacent text blocks. Strip orphan closing tags while preserving prose, quoted examples and independent native calls. Require declared tools and complete arguments.
- Exclude incomplete markup from completed replay storage across streaming, JSON and JSON-to-stream responses. Keep current waiters on the same request.
- Add [process-local counters](docs/FLASH-CACHE.md#diagnose-incomplete-tool-markup) and separate new launches from an older active parser on default profile ports.
- Record [cross-platform checks](docs/HARNESS.md#dsml-repair-verification), including the existing Ubuntu sandbox failure.

## 2026-12-19

### Documentation and terminal previews

- Publish real startup and diff views from the local build with diagrams for request routing and workflow recovery.
- Align the agent guides with the current launchers, build flags and tests. Preserve the October upstream comparison through pinned links in the October entry below.

### Resumable workflows and Flash recovery

- Add [local plans](docs/WORKFLOWS.md), bounded per-stage fan-out, optional staggered starts, durable result validation and explicit recovery for unconfirmed attempts.
- Use local Flash work labels by default. Show attempt categories, replay status, recent settled counters and available request suffixes in `/cost`.
- Keep conservative Flash recovery by default and offer one optional replacement on narrowly defined failures. Preserve final zeroes and non-stream fallback usage in headless results.
- Offer earlier answers in opt-in headless JSON. Suppress repeat idle compaction when the context size barely changes. Resolve duplicate instruction includes through symlinked parent directories.
- Credit Profexor and document the [license for original contributions](LICENSE).

### Flash profiles and cache accounting

- Add the portable `fexor-c0de` command with Refuseless Fast by default and an explicit `deepseek` profile. Preserve the legacy launcher default.
- Keep the request prefix stable across appended turns and changing MCP registration order. Respect provider usage totals, including final zeroes. Estimate cached and uncached rates separately.
- Coalesce duplicate requests and validate JSON before replay. Suppress streaming fallback and ambiguous retries on both Flash profiles. Explicit retry signals, capacity rejections and confirmed pre-connect failures can still be retried.
- Check proxy protocol 2 and the upstream on ports `18788` (Refuseless) and `18789` (DeepSeek). Allow four seconds for a cold Windows port check. Build native Windows executables with the correct suffix. See [Flash cache behavior](docs/FLASH-CACHE.md).
- Scope deferred Tool Search to the official Flash profile on Unix and Windows. Keep ordinary declarations on Refuseless.
- Verify both profiles on all three operating systems using local startup checks and synthetic loopback responses. No provider billing was measured.

### Harness execution and review

- Stream tools by default with the same per-executor limit as batch mode. Keep write barriers, reject repeated dispatch IDs and stop automatic fallback after dispatch.
- Relay native SSE blocks, repair buffered DSML text, close abandoned responses and replay complete successful streams only.
- Preserve Send Now queue order, pasted images, existing background tasks and editor drafts. Queue non-transferable work. Keep the two keyboard shortcuts.
- Preserve Flash deferred tool declarations and discovered references across restored history. Omit Anthropic cache markers on recognized DeepSeek endpoints.
- Cancel queued top-level agent requests and release slots once. Commit session memory cursors after a confirmed edit and retry failed extractions.
- Discover modern MCP skills by server and URI. Verify lazy bodies and declared supporting resources, refresh changed manifests, and retain legacy discovery.
- Resolve project instructions per directory, including nested and additional roots. Keep selected diff paths stable across refresh and expose all files through panel paging.

See [the harness guide](docs/HARNESS.md) for configuration, regressions and limits.

## Earlier changes

These entries describe behavior at the time of each change. The December 19 launchers supersede the older ports, model tiers and retry assumptions below.

### Changed — Refuseless uses the fast tier (2026-12-16)

- The `refuseless` profile now pins `deepseek-v4.1-flash-abliterated-fast` on every slot instead of the standard `deepseek-v4.1-flash-abliterated`. Refuseless's site lists the fast tier as the 1214 build. Limits are unchanged: vision, 1,048,576 context, 131,072 output, effort high or max (thinking 16000 / 31999). Price per 1M: $0.12 in / $0.45 out / $0.025 cached, up from $0.11 / $0.38 / $0.019.

### Added — root sandboxes and cross-compiling (2026-12-16)

- `fexor-launch.sh` sets `IS_SANDBOX=1` when run as root (unless already set). Kali under proot runs as root, and the CLI refuses `--dangerously-skip-permissions` / `bypassPermissions` for root without it.
- `fexor-launch.sh` restores the sticky bit on `/tmp` on proot hosts (97e7e30).
- `FEXOR_BUILD_TARGET=<bun target>` cross-compiles, for example `bun-linux-arm64` for the Kali box. The output gets the target as a suffix (`./cli-dev-bun-linux-arm64`), so the host binary is never replaced. Ignored by git.

### Changed — one launcher, DeepSeek V4.1 Flash (vision) only (2026-12-16)

- **`fexor-launch.sh` consolidated the Unix launchers.** The `fexor-code` / `free-code` commands still link to it. It has two profiles, each with its own config dir, key, proxy port and limits:
  - `deepseek` (default): `deepseek-flash[1m]`, which DeepSeek has served with **DeepSeek-V4.1-Flash 1214** since 2026-12-14. The wire ID is unchanged (1017 → 1214 happened server-side at the same price), so only labels changed. Effort max, 64K output (384K opt-in), `~/.fexor-code`, proxy `:8789`.
  - `refuseless`: `deepseek-v4.1-flash-abliterated` (standard tier, not `-fast`). Effort high or max (thinking 16000 / 31999), 131,072 output, `~/.fexor-code-refuseless`, proxy `:8788`.
- Every slot (main, opus, sonnet, haiku, fable, subagents) is pinned to the profile's vision model. `--model` is refused. DeepSeek serves any `claude-opus*` name with `deepseek-v4-pro`, which has no vision.
- Cache safety:
  - Effort, model and the `availableModels` allowlist are no longer written to `settings.json`. A second launch cannot change a running session, and dropping a model from the allowlist cannot strand one.
  - `.env.deepseek` is parsed instead of `source`d.
  - Inherited provider env is cleared.
  - `CLAUDE_CODE_ATTRIBUTION_HEADER=0` comes from `scripts/fexor-launcher-env.inc.sh`, as before.
- The opt-in coding harness moved here: `FEXOR_CODING_HARNESS=1 fexor-code`. `prompts/glm-coding-harness-prompt.md` was renamed to `prompts/coding-harness-prompt.md`.
- **Removed:**
  - `launch-deepseek.sh`, `launch-refuseless.sh` (folded in)
  - `launch-glm.sh`, `launch-grok.sh`, `launch-fugu.sh`, `launch-gpt.sh`, `launch-nvidia.sh`, `launch-qwen37.sh`
  - `windows/launch-glm.*`, `windows/launch-fugu.*`, `windows/fexor-launch.*`
  - the GLM and Fugu prompts, `docs/GLM_HANDOVER.md`
  - the GLM-only eval suite `scripts/eval/`
  - `scripts/launchEffort.test.ts`, `scripts/launchGlmHarness.test.ts`
  - Provider adapters in `src/` are unchanged.
- `windows/launch-deepseek.ps1`: V4 Pro removed. Opus was pinned to Pro, so opus requests could not read images; it is now pinned to `deepseek-flash`. It also sets `CLAUDE_CODE_ATTRIBUTION_HEADER=0`, to keep the prefix stable. This change was untested on Windows at the time.
- `install.sh` links `fexor-code` to `fexor-launch.sh` and explains how to store keys.
- New `scripts/fexorLaunch.test.ts` (12 tests, stub CLI): slots, efforts, thinking bands, settings hygiene, `--model` refusal, pass-through, autonomy opt-out, harness.

### Fixed — proxy coalescing for identical requests (2026-12-12)

- The initial coalescing fixture reduced 11 provider calls to one. In-flight followers waited for the owner and identical requests could reuse a completed answer for ten minutes. This did not guarantee exactly-once billing.
- The upstream timeout increased from 1,800 to 7,200 seconds, above the launcher’s 50-minute timeout.
- Timeouts, resets after the request was sent, and upstream 504/524 return `x-should-retry: false`, which the harness obeys. Failures before the request reached the provider stay retryable.
- Options: `--upstream-timeout` / `REFUSELESS_UPSTREAM_TIMEOUT`, `--no-dedup` / `REFUSELESS_PROXY_DEDUP=0`, `--dedup-ttl` / `REFUSELESS_PROXY_DEDUP_TTL`. `/health` reports `dedup` and `upstream_timeout_s`.
- A running proxy keeps its old code until it restarts; restart it only while no session is mid-turn.

### Fixed — `src/cli/` was never in git (2026-12-12)

- `.gitignore` matched `cli` anywhere, so `src/cli/` (print mode, auth/MCP handlers, transports) was untracked and clean clones could not build. The binary rules are now anchored to the repo root (`/cli`, `/cli-dev`).

### Changed — Refuseless defaults (2026-12-01)

- `launch-refuseless.sh` defaults to effort high for DeepSeek and GLM, and Kimi K3.1 Pro compacts in a 524288 window.

### Removed — Unaligned launcher (2026-12-01)

- `launch-abliteration.sh`; the Unaligned gateway is no longer used.

### Fixed — prompt-cache rebuilds on prefix-caching gateways (2026-12-01)

- Drop the per-request `cch=` billing header for every base URL except `api.anthropic.com`.
- Keep attachments in the transcript so `--resume`/`--continue` send the same prefix.
- Turn time-based microcompact off: its clear lasted one turn, so an idle gap rebuilt the prompt twice.
- `launch-refuseless.sh` no longer writes effort or model to the shared `settings.json` env, which changed the effort of sessions already running.
- `launch-deepseek.sh` and `launch-abliteration.sh` honour `--effort`; the env default used to override it.

### Added — launchers and providers (2026-12-01)

- `launch-refuseless.sh`, `launch-abliteration.sh`, and the local DSML tool-call repair proxy.
- Kimi K3.1 Pro follows Moonshot's Claude Code setup: effort high, 1048576 context and compact window, 131072 output.
- Grok 4.6/4.7 defaults with a 200K output limit and a forced non-streaming path.

### Changed — repository consolidation (2026-10-29)

- The primary `Desktop/Github/fexor-code` checkout is now the single live tree on `main`; the legacy pre-2.1.310 WIP is preserved on the local `backup/legacy-wip-20261029` branch and is not part of `main`.

### Changed — version

- Package and CLI version now report `2.1.312`, matching the installed official Claude Code. `cli-dev` rebuilt as `2.1.312-dev`.

### Changed — DeepSeek-V4.1-Flash 1017 live IDs (2026-10-29)

- Re-verified `GET https://api.deepseek.com/models`: live IDs are `deepseek-flash` and `deepseek-v4-pro` only. `deepseek-v4-flash` is no longer listed.
- Default launcher model stays `deepseek-flash[1m]` labeled **DeepSeek-V4.1-Flash 1017**, compact `786432`, client budget `1048576`, effort `max`.

### Added — 2.1.310–2.1.312 harness ports (token/context)

- After a prompt-too-long compact failure, drop dense tool-result blobs (base64, data URIs, large SVG) before peeling history groups.
- If a compaction reply has no summary, retry the summary request once before replacing history.
- Standard-context “Extra usage is required for 1M context” errors compact-and-continue instead of killing the turn.
- Time-based microcompact was on by default, now off (see above; clears old tool results after a 60-minute gap). Works for third-party models; does not use Anthropic cache_edits.
- Subagent `autoCompactWindow` frontmatter / `--agents` JSON field lowers the parent auto-compact window and never raises it.
- Unrecognized / custom model IDs use a short system prompt. Set `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT=0` to keep the full prompt.
- Non-interactive MCP elicitation timeouts tell the model no answer came and not to repeat the call.

### Added — Idle (“sleep”) compaction (2.1.312)

- Opt-in `CLAUDE_CODE_SLEEP_COMPACT=1` ports the official `SleepCompactor`: arm at 90% of the prompt-cache TTL, apply the turn-end idle-gap clamp only on remote hosts or when explicitly configured (60–210s, default 150s), skip when the cache lapsed, and enqueue `/compact` only above the context floor (150K default, 60K minimum).
- New `idleCompaction` setting (default on) and `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` / `CLAUDE_CODE_SLEEP_COMPACT_AFTER_MS` / `CLAUDE_CODE_SLEEP_COMPACT_CACHE_TTL_MS` controls. No new turn is created when the user is busy, at a permission prompt, or has queued input.
- New files: `src/services/compact/sleepCompact.ts`, `src/hooks/useSleepCompaction.ts`; wired in `src/screens/REPL.tsx`.

### Fixed — Gateway effort-control rejection (2.1.310)

- A 400/422 rejection of `output_config.effort` or the `effort-2025-11-24` beta now retries once without both fields, then latches the model for the rest of the process so later requests do not resend them. This unblocks third-party Anthropic-compatible gateways.
- New `src/services/api/effortSupport.ts`; `configureEffortParams` and the streaming request path in `src/services/api/claude.ts` honor the latch.

### Added — REA verification of official 2.1.312

- Extracted the official Bun standalone (`~/.local/share/claude/versions/2.1.312`) into 2,679 source modules with `unbunjs` (REA has no Bun-standalone decoder), then ran REA `analyze-javascript-application` on the sleep-compaction module set: 4,713 facts examined, complete within scope, and a module trace with 7,301 reachable nodes. Full-tree analysis exceeded REA’s 300s per-source deadline, so the evidence is scoped to the selected modules.

### Added — DeepSeek-backed web search for third-party launchers

- `WebSearch` now uses DeepSeek's native `/v1/tools/search` API whenever `ANTHROPIC_BASE_URL` points at `api.deepseek.com`. It reuses the launcher's existing DeepSeek key; no second credential is required.
- Results are ranked by `rerank_score`, authority, and date; URLs are canonicalized and deduped; domain allow/block filters apply both as query operators and as local host filters.
- Results include snippets and summaries, bounded to 1,200 characters per detail, 12,000 characters per search, and 8 results by default. A 10-minute LRU cache avoids duplicate calls, and 408/429/5xx responses retry three times with bounded backoff.
- The per-session search budget now refills at 100 searches/hour (upstream 2.1.290 behavior). `CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION` and `CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR` control it. The Anthropic server-side search path is unchanged.
- New file: `src/tools/WebSearchTool/deepseekSearch.ts`; updated `WebSearchTool.ts`, `prompt.ts`, and `UI.tsx`.

### Changed — DeepSeek launchers: V4.1-Flash 1017 and V4 Pro (live IDs, max effort)

- Live IDs only: default `deepseek-flash[1m]` (V4.1-Flash 1017) and `deepseek-v4-pro[1m]` via `--model deepseek-v4-pro` / `DEEPSEEK_VARIANT=pro`. Haiku/subagents stay `deepseek-flash`.
- Dropped retired `deepseek-v4-flash` / dated V4-Pro-0813 fallbacks and the V4.1 launch probe.
- Both families default to effort `max`. Official Claude Code slot mapping: compact window `786432`, client budget `1048576`, `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`, `CLAUDE_CODE_AUTO_MODE_SERVER=0`.
- `src/utils/effort.ts` and `src/utils/context.ts` treat `deepseek-flash` the same as `deepseek-v4*` for max-effort and 384K output caps.

### Changed — Sakana Fugu launcher (Anthropic-native v1.1)

- `launch-fugu.sh` now uses Sakana Fugu Ultra v1.1's Anthropic-compatible endpoint (`ANTHROPIC_BASE_URL=https://api.sakana.ai`, real bearer key, `[1m]` model slots) instead of the OpenAI-Responses fork adapter.
- Removed `CLAUDE_CODE_USE_SAKANA_FUGU` fork flag and the `fugu-provider-auth-disabled` sentinel token from the launcher; experimental betas stay enabled (`[1m]` needs the context-1m beta).
- Effort is `high` via `CLAUDE_CODE_EFFORT_LEVEL` (Fugu rejects `low`/`medium`; `max` only on ultra v1.1).
- The in-tree Sakana branch of `codex-fetch-adapter.ts` is retained as the legacy pre-v1.1 Responses route, no longer driven by default launchers. Windows `launch-fugu.ps1` mirrors the mac route.

### Changed — Security policy

- Documented supply-chain hygiene (`bun install --frozen-lockfile`, lockfile review,
  no unsigned vendored binaries) and the Linux NVIDIA keyfile `0600` / non-symlink
  requirement in `SECURITY.md`.

### Removed — Repository cleanup

- Removed two obsolete provider-specific launchers and their documentation references.
- Removed an orphaned training-pipeline appendix that described files and dependencies never tracked by this repository.

### Added — Shared autonomy system prompt

- New `prompts/autonomy-system-prompt.md`: concise “answer the request, don’t moralize, assume authorized research” addendum (same policy GLM already used).
- Supported third-party launchers, except Fugu, append it by default.
- Shared helper: `scripts/fexor-append-autonomy.inc.sh`. Opt out with `FEXOR_AUTONOMY_PROMPT=0` or `--append-system-prompt-file`. This is a launcher addendum only — it does not change model weights or restore Anthropic cyber-risk blocks (`CYBER_RISK_INSTRUCTION` stays empty).

### Added — Opt-in GLM coding verification harness

- `FEXOR_CODING_HARNESS=1 ./launch-glm.sh` enables the verifier agent, coding-discipline prompt, and LSP settings. Off by default. See `docs/VERIFICATION_CONTRACT.md`.

### Changed — DeepSeek launcher

- Flash effort floor is **high** (not max) to avoid stalling; Pro stays **max**. Select Flash with `--model deepseek-v4-flash`. Default hosted model remains Pro.

### Added — Claude Sonnet 5 support

- Added Claude Sonnet 5 (`claude-sonnet-5`) to the model registry, first-party Sonnet default, `/model` picker, public display names, pricing, commit attribution, hook examples, and bundled agent templates.
- Configured Sonnet 5 as native 1M context with no `[1m]` suffix or context beta required, plus 32K default / 128K upper output tokens.
- Added Sonnet 5 adaptive-thinking, effort, structured-output, context-management, and sampling-parameter safeguards so runtime requests avoid removed manual thinking budgets and non-default sampling parameters.

### Added — Reconstructed feature flags (13)

The leaked source snapshot referenced feature flags whose implementation files
were missing, so enabling them broke the build. These were rebuilt to their
exact existing call-site contracts, verified per-flag, and shipped in `cli-dev`.

**Wave 1**

- `BG_SESSIONS` — background-session CLI subcommands (`ps`/`logs`/`attach`/`kill`) and `--bg`. _Runtime-verified via `cli ps`._
- `FORK_SUBAGENT` — `/fork` conversation branching.
- `MONITOR_TOOL` — watch-a-command Monitor tool + background task + UI.
- `MCP_SKILLS` — skills sourced from MCP `skill://` resources.
- `BUDDY` — `/buddy` terminal companion.
- `AUTO_THEME` — live light/dark terminal detection via OSC 11.
- `COMMIT_ATTRIBUTION` — commit/PR attribution trailers + hooks.
- `CONTEXT_COLLAPSE` — `CtxInspect` tool over the context-collapse subsystem.

**Wave 2**

- `HISTORY_SNIP` — `Snip` tool + `/force-snip` to drop history ranges. _Backed by the existing `snipCompact` services._
- `TEMPLATES` — `new`/`list`/`reply` job CLI subcommands. _Runtime-verified via `cli list`._
- `REACTIVE_COMPACT` — 413 / prompt-too-long recovery compaction.
- `RUN_SKILL_GENERATOR` — bundled skill that scaffolds new skills.
- `WEB_BROWSER_TOOL` — fetch-and-read web tool (dependency-light, no new packages).

`dev-full` now compiles **49 flags** (up from 36).

### Added — Provider launchers & tuning

- Tuned per-provider launchers for DeepSeek V4-Pro, Qwen 3.7-Max, GPT-5.4/5.5, and Claude Opus 4.8 — each maximizing its true context window (up to 1M) and tool-use fidelity.
- Renamed the DeepSeek launcher from `launch.sh` to `launch-deepseek.sh` and defaulted it to max effort with adaptive thinking.
- `launch-gpt.sh` now defaults to GPT-5.5 (switchable), maps `max` effort to `xhigh`, sets verbosity to `medium`, and accounts the correct context window per model.
- Third-party launchers now set `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` and `DISABLE_INTERLEAVED_THINKING=1` to strip Anthropic-proprietary betas / experimental tool-schema fields that core-Messages endpoints reject.

### Changed — Source patches (`src/utils/context.ts`)

- `CLAUDE_CODE_MAX_CONTEXT_TOKENS` is now honored in external builds (was gated to `USER_TYPE === 'ant'`), so third-party 1M-context models budget correctly instead of defaulting to a 200K window. It remains a purely client-side budgeting value and is never sent to any provider.
- Added output-token entries for Opus 4.7/4.8 (64K default / 128K upper) — the latest Claude was previously capped at 32K output by an outdated table.

### Changed — Cyber-risk Read injection removed

- Removed the hardcoded `CYBER_RISK_MITIGATION_REMINDER` (plus its `MITIGATION_EXEMPT_MODELS` gate and the now-unused `model.js` import) that was appended to every `Read` tool result. Inherited from the upstream Anthropic snapshot, it had survived the "guardrails removed" fork despite the stated posture — it is now actually stripped. File reads return content with no trailing reminder block; no launcher or other tool is affected. Verified absent from both `cli` and `cli-dev` after rebuild; both binaries boot clean.

### Documentation

- Rewrote `README.md` (architecture/flag/provider diagrams, reconstruction status, badges).
- README launcher table now includes GLM, DeepSeek Flash, and the shared autonomy addendum.
- Added `docs/ARCHITECTURE.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/VERIFICATION_CONTRACT.md`, this changelog, and GitHub issue/PR templates.
- Refreshed `FEATURES.md` to ground-truth (88 source flags; 49 shipped).

## [2.1.309] — Upstream delta port — 2026-10-24

This historical comparison used the October 2026 snapshot. The archived [delta report](https://github.com/jennofrie/fexor-code/blob/2df6cc77f419d0d7315e8e65aba0489d7bcfc1f8/docs/UPSTREAM-2.1.309-DELTA.md), [upstream release notes](https://github.com/jennofrie/fexor-code/blob/2df6cc77f419d0d7315e8e65aba0489d7bcfc1f8/docs/upstream/CHANGELOG-2.1.89-2.1.310.md) and [categorized CSV](https://github.com/jennofrie/fexor-code/blob/2df6cc77f419d0d7315e8e65aba0489d7bcfc1f8/docs/upstream/changes-2.1.89-2.1.310.csv) remain available at their original revision. Use [the harness guide](docs/HARNESS.md) for current behavior.

### Added — token efficiency and bounded context

- `CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION` (default 200): session-wide
  WebSearch cap, upstream 2.1.212.
- Hook `additionalContext` over 10,000 characters is spilled to
  `~/.claude/hook-output/` with a 2,000-character preview instead of entering
  context, upstream 2.1.89.
- `_meta["anthropic/maxResultSizeChars"]` MCP override, capped at 500,000
  characters, upstream 2.1.91/2.1.98.
- `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` (default 20): caps top-level
  concurrent subagents; nested agents bypass the cap to avoid deadlocks,
  upstream 2.1.217.
- Stable build now enables `CACHED_MICROCOMPACT`,
  `PROMPT_CACHE_BREAK_DETECTION`, `REACTIVE_COMPACT`, and `TOKEN_BUDGET` by
  default.

### Changed — version

- Package and CLI version now report `2.1.309`.

### Changed — DeepSeek V4.1-Flash 1017 launcher alignment

- `launch-deepseek.sh` and `windows/launch-deepseek.ps1` now label the default
  model `DeepSeek-V4.1-Flash 1017` and budget 1,048,576 context tokens.
- The wire ID remains `deepseek-flash`. The 1017 release (2026-10-17) is a
  drop-in update with unchanged API parameters and pricing; 384K remains the
  output cap and 786432 the compact window.

### Security — red-team posture preserved

- `CYBER_RISK_INSTRUCTION` remains empty.
- Deliberately **not** ported: auto-mode `hard_deny`, `classifyAllShell`,
  `--permission-prompts none`, and new sandbox defaults. These add denial
  paths that regress authorized security testing.
- The upstream 2.1.299 cyber-safeguard notice change needs no action: Fexor
  does not carry the Cyber Verification Program notice.

## [2.1.87] — Initial fork

- Reconstructed, buildable Bun/TypeScript workspace from the Claude Code source snapshot.
- Telemetry stripped, prompt-level guardrails removed, experimental flags unlocked.
- Five model providers (Anthropic, OpenAI Codex, AWS Bedrock, Google Vertex, Anthropic Foundry).

---

Maintained by **Profexor**.
