# Fexor Code harness and verification

The [workflow runner](WORKFLOWS.md) and recovery checks compare [`acc3606`](https://github.com/jennofrie/fexor-code/commit/acc3606f3848422db224ea59168787f4fc13d397) to `530922a`. Earlier December 19 work covers the execution and review changes in `daaf0fb9`, provider cache handling in `168a071f` and Windows startup in `05c66e27`. The original comparison point is `0481a87`. See [Flash profiles and caching](FLASH-CACHE.md) for commands, credential lookup and billing limits. The fork’s release line remains 2.1.312. Local tests establish neither upstream parity nor live provider performance.

## Operating the harness

Build with `bun run build:dev:full` for the launcher. It runs `cli-dev`. The stable `bun run build` produces `cli` with the smaller default flag set. The full build includes `MCP_SKILLS`. Direct binary version checks skip proxy startup. The `fexor-c0de` wrapper resolves the selected profile and can start its proxy before forwarding `--version`. An existing long-running proxy keeps its loaded code until its next start.

| Setting | Behavior |
| --- | --- |
| `FEXOR_TASK_LABELS` | `local` by default for Flash, `off` to skip, `model` for generated labels. |
| `FEXOR_RECOVERY_MODE=compatibility` | Opt into one potentially billable speculative replacement on eligible Flash failures. See [failure handling](FLASH-CACHE.md#choose-recovery-behavior). |
| `FEXOR_EARLIER_RESULTS=1` | Include `earlier_results` in non-verbose headless JSON. Earlier successful answers remain in order, separate from the final result. Verbose and streaming formats stay unchanged. |
| `FEXOR_WORKFLOW_CONCURRENCY` | 1–16 active workflow workers per run, default 4. `FEXOR_WORKFLOW_STAGGER_MS` delays additional starts within a stage, default 0. |
| `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY` | Positive safe integer. Default 10 per scheduler. Two active schedulers can each use their configured budget. |
| `CLAUDE_CODE_DISABLE_STREAMING_TOOL_EXECUTION=1` | Wait for the model turn before scheduling tools. The default is streaming dispatch. This setting controls execution timing independently of SSE transport. |
| `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` | Top-level limit, default 20. Nested agents retain their existing bypass to avoid waiting on a parent slot. |
| `CLAUDE_CODE_DISABLE_SESSION_MEMORY=1` | Disable automatic and manual extraction. When enabled, a forked model turn can incur provider usage during normal operation. |
| `ENABLE_TOOL_SEARCH=false` | Disable tool search. The official `deepseek` profile allows deferred fields on supported Flash requests. The default `refuseless` profile uses ordinary tools. An explicit `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` before launch disables that exception. |

Use **Ctrl+Enter** for Send Now. Use **Ctrl+X Ctrl+S** when the terminal reports plain Enter. A pending shell submission is queued. A prompt behind an earlier shell command requests interruption. Generation is interrupted through the existing abort controller. Registered foreground shells and agents can move to the background. Input waits when the active tool cannot transfer. Viewed agents retain their input routing.

Use **/diff** to inspect the working tree or a turn. The classic dialog supports Tab, arrows, Page Up and Page Down. Open a current file, press Tab to focus Ask, then Enter to attach without submitting. Mouse-enabled fullscreen terminals at least 48 columns wide can toggle the side panel with **/diff**. Page through files six at a time. Ask appends to a prompt draft. A shell draft is stashed before changing to prompt mode. If the stash is occupied, the operation stops. **/review** remains the separate model-assisted path.

## Implementation map

| Area | Implementation and invariants | Offline evidence |
| --- | --- | --- |
| A · Scheduling | `src/services/tools/` shares limit parsing. The streaming executor tracks tool IDs, honors exclusive barriers, drains only deliverable results, and handles missing, repeated and rejected outcomes. `src/query.ts` and `src/services/api/claude.ts` consult dispatch state before automatic fallback. | `trials/executor.mjs` and `schedule.mjs`. Both schedulers produced 14 results in each of four cap tests. Peaks were 1, 2, 4 and 10. The base streaming fixture reached 12 at each cap. A late cancellation preserves a completed result. `wire.ts` simulates a reset after a native tool block with one SDK request and zero fallbacks. |
| B · Proxy | Incremental native blocks, DSML across adjacent plain text blocks, JSON and SSE validation, duplicate suppression, owner/follower coordination, early upload-error recovery and single pre-delivery broken-pipe retry. Incomplete DSML bypasses completed replay storage. | [Proxy checks](#dsml-repair-verification) (32 cases on macOS; 28-case cross-platform baseline) plus compiled loopback cases. |
| C · Send Now | `PromptInput.tsx` routes through normal submission. `REPL.tsx` transfers registered work without restarting it. `queueProcessor.ts` batches consecutive inputs of the same mode and priority. `messageQueueManager.ts` prevents mid-turn delivery across a shell or slash boundary. `handlePromptSubmit.ts` forwards each draft’s own images. | `sendNow.test.ts` and `trials/send.ts` exercise bindings, disposition, a simulated child behind the real shell wrapper, queue order, input expansion, named-agent selection and third-draft image forwarding. |
| D · Tool Search | `providerCapabilities.ts` identifies the official hostname and a launcher-marked loopback. The Unix and Windows launchers scope deferred loading to official Flash. `toolSearch.ts`, `api.ts` and `claude.ts` retain deferred declarations and references on supported requests and omit Anthropic cache annotations for both Flash profiles. | `scripts/fexorLaunch.test.ts` uses a stub executable. `trials/wire.ts` captures serialized SDK parameters for 13 combinations over initial, discovered and restored histories. Pro and unknown hosts default to ordinary declarations. |
| E · Agents and memory | `agentConcurrency.ts` removes canceled waiters and returns an idempotent release. `runAgent.ts` releases in finally. `sessionMemory.ts` checks the requested path, Edit ID, successful result and abort state before recording progress. Extraction state clears in finally. | Agent and memory tests plus `trials/memory.ts`. A throw and a returned failed edit left the cursor unset. A subsequent confirmed edit advanced it. The opt-out suppressed another writer call. |
| F · MCP | `mcpSkills.ts` requires resources and the skills extension, validates complete pages and tracks cursor and URI identity. Names include a stable server/URI suffix. The cache checks connection identity and expiry on lookup. Invalid bodies trigger a same-URI refresh. Static manifests require UTF-8 byte length and SHA-256. Dynamic resources have no declared digest. Parsed frontmatter must match. `ReadMcpResourceTool` checks declared supporting files on read. Legacy `skill://` discovery stays eager. | `mcpSkills.test.ts` lists 100 entries in two pages with zero body reads. `trials/skills.ts` covers malformed pages, refresh, stale entries and collisions. `trials/sdk.ts` connects the real SDK in memory twice, verifies invalidation and rejects a modified supporting file. |
| G · Context | `claudemd.ts` checks both Claude locations per directory. It falls back to `AGENTS.md` when neither provides instructions. Previously included files retain precedence. Cache keys include the working directory, additional roots and external-include option. | `trials/agents-instructions.ts` and `dirs.ts` exercise synthetic trees, nested and sibling isolation, includes, repeated visits and directory changes. |
| H · Review | `App.tsx` supplies views through `DiffHost`. The command registry stays independent of the rendering tree. Path-based selection survives reordered files. Refresh waits for both Git operations. Narrow or overlay layouts hide the panel. | `diff.test.ts` checks routing and draft planning. `check-diff.sh` renders the classic dialog at 48, 88 and 144 columns, clicks Next, file seven and Ask in the panel, and measures peak refresh concurrency of one even when stats fail. |

## Provider verification

`trials/wire.ts` exercises the streaming executor with a simulated write. A stream reset after dispatch produced one SDK request, one write, one terminal result and no automatic fallback. The request captures also cover both providers, previous-message stability, MCP ordering and restored history.

`trials/cache.ts` supplies synthetic usage. Each profile finished with 800 cached input tokens and zero uncached tokens. A local replay added no duplicate estimated charge. Seven simulated errors per profile produced no second SDK call.

For the earlier Flash rollout, both binaries built on macOS, Ubuntu and Windows 11. A separate two-turn loopback check drove `cli-dev` with tools disabled on each platform for both profiles. Each run made two requests. The earlier messages, model and system prefix stayed stable. The stub supplied 123 uncached and zero cached input tokens on turn one, then 23 uncached and 100 cached on turn two. These injected values test accounting. The check did not contact either provider.

## DSML repair verification

On December 20 the [parser](https://github.com/jennofrie/fexor-code/commit/4a94c0a303cafea53f22f6dc7f60bd9748b68316) and [launcher](https://github.com/jennofrie/fexor-code/commit/5208fb2a4146d79f45213a770d8251aa13dc54db) were checked with synthetic inputs. Each full development build reports the parser commit. The launcher change runs outside the binary. Both profile wrappers booted on each platform.

| Platform | Proxy suite | Additional checks |
| --- | --- | --- |
| macOS | 28 passed | 196 Bun tests passed in 31 files. Both compiled profile paths passed `trials/workflow_loopback.py`. A new launch selected a separate verified proxy while the original port was busy. |
| Ubuntu | 28 passed | Both compiled profiles passed loopback. `./trials/check.sh --suite` exited 1 with 195 passes and the known Bubblewrap failure in `protected verification snapshot`. The OS returned `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`. |
| Windows 11 | 28 passed | Both wrappers passed `--version`. A separate direct `cli-dev.exe` loopback test used two model selections and two malformed replies each. All four requests retained 100 synthetic cached tokens each. The full Bun suite was not run on Windows. |

Each compiled malformed-markup case sent exactly one request to a local fixture provider. Tests covered ordinary prose with a trailing tag sequence and markup alone. The Unix fixture included conservative and compatibility modes for the prose case. Windows tested compatibility mode directly against the fixture proxy. These results measure client requests. They cannot establish live provider cache hits or cost savings.

Run `python3 -B trials/proxy_stream_test.py` from the checkout, using `python` on Windows. The suite checks every split point of the sample envelopes, required fields, quoted examples, transport failure, early HTTP error recovery on interrupted uploads, single pre-delivery broken-pipe retry, non-retryable post-send resets, waiting followers and all three response paths. See [counter definitions and startup behavior](FLASH-CACHE.md#diagnose-incomplete-tool-markup).

On December 23 the proxy upload-recovery update passed 32 proxy tests (`trials/proxy_stream_test.py`), `trials/cache.ts`, `trials/wire.ts`, 13 launcher tests (`scripts/fexorLaunch.test.ts`) and `trials/workflow_loopback.py` on macOS. Ubuntu and Windows 11 were not re-run for this proxy-only update.

## Workflow and recovery verification

On macOS with Bun 1.3.11 the isolated `530922a` baseline passed 185 tests in 29 files. The `acc3606` suite passed 196 tests in 31 files. Python passed 19 proxy checks. The stable and full development binaries built and booted. TypeScript still exited 2 with 1,468 diagnostics on both copies and no new normalized diagnostic. Dependency-cruiser reported 6,608 violations on each with no new directed violation after temporary build shims were removed.

| Check | Observed result |
| --- | --- |
| `bun test src/services/workflows/engine.test.ts` | 45 results reused and 19 workers started on resume. Synthetic peaks matched 1, 2, 4, 8 and 16. Forced process death released ownership and left an unconfirmed attempt blocked. |
| `python3 -B trials/workflow_loopback.py` | Both Unix profiles ran two tool-free workers, then reused both with no new calls. Confirmed stable two-turn prefixes, one eligible replacement, no speculative resend for partial text or a no-retry header, and final usage of 0 fresh / 100 cached or 123 fresh / 50 cached for the respective fixtures. |
| Headless results | Unit test covers ordering and errors. Compiled fixture covers single-answer opt-in and unchanged stream JSON. The CLI requires stream JSON output for stream JSON input. A mounted background-completion race remains untested. |
| Existing fixtures | Executor and all nine lifecycle modes, memory, wire, cache, skills, SDK, instruction discovery, directory aliases, Send Now, rendered diffs at 48/88/144 columns, panel and refresh fixtures passed individually. |
| PowerShell 7 on macOS | Both profile launch paths ran the deterministic local workflow with networking blocked. This earlier workflow run used PowerShell on macOS. The December 20 Windows checks above cover startup and response repair. |

The earlier Ubuntu results below remain separate. No paid inference was used. The idle compaction test checks material size change after scheduling. It cannot validate summary quality or provider retention.

## Reproduce on Ubuntu

Use a disposable checkout with dependencies installed and Bun on PATH. The scripts run their fixtures with isolated homes and synthetic input. The loopback server binds to 127.0.0.1. Keep this verification independent of provider profiles.

```sh
export PATH="$HOME/.bun/bin:$PATH"
git diff --check 0481a87 HEAD
./trials/check.sh
./trials/check-diff.sh
./trials/check.sh --suite
bun run build:dev:full
./cli-dev --version
bun run build
./cli --version
```

In the earlier Ubuntu run, the fixture-only command and rendered checks passed. The full suite exited 1 with 184 passes and one failure across 29 files. The standalone fixtures and Python tests are separate from the Bun count.

The same protected verification test failed on the base and candidate with `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`. Keep this failure visible. The sandbox behavior was unchanged.

For a paired source comparison, run these commands in separate clean copies of the base and candidate with identical dependencies. Finish any builds first because the build creates temporary shims.

```sh
node --max-old-space-size=12000 node_modules/typescript/bin/tsc --noEmit --pretty false --ignoreDeprecations 6.0
bun node_modules/.bin/depcruise src --config .dependency-cruiser.cjs --output-type json
```

For the original `0481a87` to `daaf0fb9` comparison, TypeScript exited 2 on both. Normalizing checkout paths and line/column offsets, the diagnostic multiset went from 1,471 to 1,468 with zero additions. The JSON graph comparison found 6,626 then 6,608 distinct directed violation pairs with zero additions. The later Flash comparison retained 1,468 TypeScript diagnostics. The graph counts describe only the original harness comparison.

## Remaining verification gaps

1. Run a fully mounted REPL through Send Now during foreground work, rapid key repeats, agent switches and a terminal resize. The fixtures isolate the key map, queue, shell wrapper, draft decisions and rendered views. They do not simulate every physical terminal or a full remote session.
2. Exercise a real MCP resource-list notification through the mounted connection manager. The SDK fixture explicitly invalidates the cache. `getMcpSkillByUri` is an adapter entry point. No new interactive URI picker or supporting-file browser is provided.
3. Keep model and provider comparisons separate. A serialized request proves its shape. It cannot establish vendor acceptance, cache reuse, task quality or throughput. Launcher checks resolved local profiles with `--version`. No live inference or paid requests were made.
4. Recheck the protected snapshot on a host supporting the required Bubblewrap operation. Compare against the same base before assigning a regression.
5. Plugin refresh, TaskCompleted and model-assisted review still need end-to-end coverage. The rendered review fixtures cover `/diff`.
