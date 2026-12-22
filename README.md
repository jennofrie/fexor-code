<div align="center">

# Fexor Code

<img src="assets/fexor-terminal.jpg" alt="Fexor Code startup in a dark terminal against a castle in the fog. The welcome panel shows the Refuseless Flash profile and the fexor-c0de working directory." width="1024" />

A terminal coding assistant for macOS, Ubuntu and Windows 11.

[Flash profiles and caching](docs/FLASH-CACHE.md) · [Harness guide](docs/HARNESS.md) · [Workflows](docs/WORKFLOWS.md) · [Changelog](CHANGELOG.md)

</div>

Fexor Code runs a streaming tool loop, coordinates subagents and lets you review changes in the terminal. The `fexor-c0de` command uses **Refuseless DeepSeek V4.1 Flash 1214 Fast Abliterated** by default. Choose `deepseek` to use the official DeepSeek service.

The screenshot shows the actual `fexor-c0de` launcher. Its welcome panel still says **Free Code**. The project name is **Fexor Code**.

## Start a session

If the command is already on your PATH, run it from the project you want to work on.

```sh
fexor-c0de                 # Refuseless Fast by default
fexor-c0de deepseek        # Official DeepSeek Flash
fexor-c0de refuseless      # Explicit Refuseless Fast
fexor-c0de --version       # Check launcher startup without inference
```

The command contains a **zero** in `c0de`. The GitHub repository and the old `fexor-code` command use the letter **o**. The legacy installer links `fexor-code` to `fexor-launch.sh`, which defaults to official DeepSeek. An explicit profile takes precedence over `FEXOR_PROFILE`.

| Profile | Model sent to the provider | Local proxy | Default effort |
| --- | --- | --- | --- |
| `refuseless` | `deepseek-v4.1-flash-abliterated-fast` | `127.0.0.1:18788` | `high` |
| `deepseek` | `deepseek-flash` | `127.0.0.1:18789` | `max` |

Each profile has its own credential, configuration directory and proxy. Keep a conversation on one profile to preserve the best chance of prefix reuse. See [credential lookup and profile settings](docs/FLASH-CACHE.md#credentials-and-profile-settings).

## Build from source

Use Git, [Bun](https://bun.sh) 1.3.11 or later and Python 3.10 or newer. The Unix launcher uses zsh and `python3`. The Windows launcher uses Windows PowerShell 5.1 or later and `python`.

```sh
git clone https://github.com/jennofrie/fexor-code.git fexor-c0de
cd fexor-c0de
bun install --frozen-lockfile
bun run build:dev:full
```

The launchers use **`cli-dev`**. Rebuild with `bun run build:dev:full` after pulling executable changes. Running `bun run build` alone updates the separate stable binary.

| Task from the checkout | macOS or Ubuntu | Windows PowerShell |
| --- | --- | --- |
| Check the binary without credentials or proxy startup | `./cli-dev --version` | `.\cli-dev.exe --version` |
| Start Refuseless Fast | `./fexor-c0de refuseless` | `.\windows\fexor-c0de.cmd refuseless` |
| Start official DeepSeek | `./fexor-c0de deepseek` | `.\windows\fexor-c0de.cmd deepseek` |

Configure the selected provider locally before launching a profile. The wrapper can start a proxy even with `--version`. Neither version check validates an account. For a command on PATH, follow the platform steps below.

### Run from another project

On macOS or Ubuntu, link the wrapper once from the checkout and ensure `~/.local/bin` is on PATH. The command below leaves an existing link in place.

```sh
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/fexor-c0de" "$HOME/.local/bin/fexor-c0de"
```

On Windows, add the checkout's `windows` directory to your user PATH and open a new terminal. Use `Get-Command fexor-c0de` to confirm which launcher resolves. On macOS or Ubuntu use `command -v fexor-c0de`.

## Inside the harness

| Area | Behavior |
| --- | --- |
| Tool scheduling | Independent reads run concurrently, with a default limit of 10 per scheduler. Exclusive writes wait for earlier reads. Later reads wait for the write. |
| Streaming and recovery | Native tool calls can arrive early. The proxy joins adjacent text fragments, repairs complete DSML calls and removes stray tool tags. Incomplete markup never triggers a replacement generation by itself. |
| Agents and memory | Queued top-level agents can cancel without consuming a slot. Releasing a slot twice has no effect. Session memory advances its cursor only after a confirmed edit. |
| Tools and MCP skills | Official Flash can defer tool schemas while keeping declarations stable across turns. Refuseless uses ordinary declarations. Modern MCP skills load bodies on invocation and verify declared manifests. |
| Project context | Each directory tries `CLAUDE.md` and `.claude/CLAUDE.md` first. If neither supplies instructions, it falls back to `AGENTS.md`. |
| Send Now | **Ctrl+Enter** or **Ctrl+X Ctrl+S** queues a draft behind existing messages. The second shortcut works in terminals that report Ctrl+Enter as Enter. |
| Code review | `/diff` opens a dialog or a persistent fullscreen panel. Ask attaches a patch to the draft without sending it. `/review` runs model-assisted review. |

### Review a patch before sending it

Open `/diff`, select a file and press **Tab** to focus Ask. Press **Enter** to attach the patch to your draft. You can edit the question before sending it.

![The running diff viewer shows twelve added lines from the bundled workflow example and the Enter attach shortcut.](assets/fexor-diff.jpg)

*The CLI is reviewing [the example workflow](trials/workflow-local.json) staged in a disposable Git repository.*

See the [harness guide](docs/HARNESS.md) for runtime switches, queue behavior, fixtures and known test gaps. The [optional coding verification contract](docs/VERIFICATION_CONTRACT.md) is separate from the default tool loop.

## Resume a batch

Use `workflow` for independent, read-only analysis. A plan can filter, deduplicate and combine inputs locally, then distribute the remaining items across model workers. The default is four active workers per run, configurable from 1 to 16. A local journal preserves confirmed answers. A worker interrupted before confirmation requires an explicit retry decision.

```mermaid
flowchart TD
    A["Resume a saved plan"] --> B{"Plan and profile match?"}
    B -->|No| C["Start a new run with a new ID"]
    B -->|Yes| D{"Unconfirmed attempts?"}
    D -->|Yes| E["Check provider usage before retrying"]
    E -->|"Explicit retry"| F["Validate saved answers"]
    D -->|No| F
    F -->|"Valid"| G["Reuse completed items"]
    F -->|"Damaged result"| C
    G --> H["Run remaining items within budget"]
    H --> I["Return results in input order"]
```

The [restart test](src/services/workflows/engine.test.ts) simulates 64 items. It interrupts the run after 45 confirmed results, resumes the other 19 and checks the order of all 64 answers.

To try the local filtering steps shown in the diff above, run this example from the repository after building.

```sh
./cli-dev workflow run trials/workflow-local.json --no-session-persistence
```

This returns `src/a.ts, src/b.ts` with zero model calls. See [workflow plans and recovery](docs/WORKFLOWS.md) for provider-backed maps, budgets, status, storage and cancellation.

## Caching and costs

Use `/cost` to see **cached input, uncached input and estimated cost**. A new turn still sends history. Both services decide which matching prefixes qualify for a discount. Cached tokens can still incur charges.

```mermaid
flowchart LR
    A["Flash request"] --> B{"Profile proxy"}
    B -->|"Completed match"| C["Replay locally"]
    B -->|"Still in flight"| D["Wait for the owner"]
    B -->|"New request"| E["Selected provider"]
    E --> F{"Complete reply with valid markup?"}
    F -->|"Yes"| G["Deliver and retain for local replay"]
    F -->|"Broken DSML"| H["Keep usable content, skip replay storage"]
    F -->|"Transport failed"| I["Apply recovery policy"]
```

The [offline cost fixture](trials/cache.ts) shows the same 800 cached tokens twice. The first line records simulated provider usage. The second is a local replay of that reply, so Fexor counts the estimated charge once.

Fexor keeps earlier text blocks and MCP tool order stable. The local proxy combines identical concurrent requests and replays up to 32 completed responses for up to 10 minutes by default. Both profiles default to conservative recovery. Opting into `FEXOR_RECOVERY_MODE=compatibility` permits one replacement after a qualifying early cutoff or unhinted HTTP 500. A second generation can cost money.

**If a reply contains broken tool markup**, Fexor keeps usable prose and native calls. A markup-only reply produces a local notice when no tool can be recovered. Check [local repair counters](docs/FLASH-CACHE.md#diagnose-incomplete-tool-markup) before resending. A deliberate resend can be billable. The proxy cannot force a provider cache hit.

Flash uses local work labels by default. `/cost` groups attempts, retries and replays by purpose. Recent completed calls include the last eight characters of a request reference when available. Compare settled dashboard rows. A running request can show its full input size before final cache counters arrive.

See [Flash caching and pricing](docs/FLASH-CACHE.md) for the distinction between provider cache hits and local replay, estimate limits and offline checks.

## Verification

```sh
python3 trials/proxy_stream_test.py
bun run trials/wire.ts
bun run trials/cache.ts
bun test src/services/workflows/engine.test.ts
python3 -B trials/workflow_loopback.py  # Unix launcher after a full build
```

The [December 20 checks](docs/HARNESS.md#dsml-repair-verification) passed **28 proxy tests per platform** on macOS, Ubuntu and Windows 11. All three full development builds booted. The Mac passed 196 Bun tests. Ubuntu passed 195 with one existing Bubblewrap failure. The Windows run covered the proxy, launcher and compiled loopback cases. On December 23 the proxy upload-recovery update passed **32 proxy tests**, `cache.ts`, `wire.ts`, 13 launcher tests and compiled loopback checks on macOS. No paid inference was used.

## Search, context and voice

### Web search

The official `deepseek` profile uses its existing credential to search directly through DeepSeek. Search has its own request budget and a ten-minute local results cache. The Refuseless profile does not configure official DeepSeek search. See [web search settings](docs/ARCHITECTURE.md#web-search).

### Context and build options

The 2.1.312 release line includes token budgeting, compaction recovery and gateway effort fallback. Idle compaction is opt-in with `CLAUDE_CODE_SLEEP_COMPACT=1`. A repeat idle compaction requires a context-size change of at least 5% and at least 1,024 tokens. Its local timer cannot determine when a provider will evict a cached prefix. See the [integration history](CHANGELOG.md) for the original ports and tuning options.

The stable build enables five flags. The full development build enables 49, including `MCP_SKILLS`. See the [feature audit](FEATURES.md) and [architecture guide](docs/ARCHITECTURE.md) for details on compile-time flags, additional source adapters and the request loop.

### Voice mode

`/voice` (push-to-talk dictation) is compiled into every build, but it has two halves with different requirements:

- 🎙️ **Recording** uses [SoX](http://sox.sourceforge.net/) (`brew install sox`) — provider-agnostic.
- **Transcription** requires a claude.ai OAuth login for Anthropic's `voice_stream` endpoint.

| Launcher / binary                             | `/voice`                           |
| --------------------------------------------- | ---------------------------------- |
| `cli` / `cli-dev` after `/login` to claude.ai | ✅                                 |
| `fexor-launch.sh` (DeepSeek / Refuseless)     | ❌ transcription is claude.ai-only |

**To use it:** `brew install sox`, run `./cli-dev`, `/login` to your claude.ai account, run `/voice`, and hold **Space** to talk.

## Project and support

Fexor Code is an independent, source-available fork based on the Claude Code source snapshot exposed in the March 2026 npm distribution. **2.1.312** identifies this fork’s release line. It does not establish parity with later Claude Code releases. The upstream source remains the property of Anthropic. This project is maintained by **Profexor** without affiliation with or endorsement by Anthropic.

- [Contributing and build workflow](CONTRIBUTING.md)
- [Security reporting and credential handling](SECURITY.md)
- [Release history](CHANGELOG.md)
- [Guide for returning contributors and coding agents](docs/agents/domain.md)

Both screenshots show excerpts of live terminal output captured from the [December harness build](https://github.com/jennofrie/fexor-code/commit/acc3606f3848422db224ea59168787f4fc13d397) with an isolated profile and networking blocked. The captured ANSI stream was rendered in xterm.js with a gold palette over [Phil Hearing’s castle photograph](https://unsplash.com/photos/a-black-and-white-photo-of-a-castle-on-a-foggy-day-tQ56NqE_d0o) under the [Unsplash License](https://unsplash.com/license).

The [license](LICENSE) covers only original contributions controlled by Profexor. Upstream material and dependencies retain their own terms. The repository carries no warranty.
