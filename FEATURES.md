# Build variants and feature flags

The [build script](scripts/build.ts) selects the compiled code. [Package scripts](package.json) choose the build command. A compiled feature can still need runtime configuration, a native dependency or a remote service.

| Command | Host output | Features |
| --- | --- | --- |
| `bun run build` | `cli` | Defaults |
| `bun run compile` | `dist/cli` | Defaults |
| `bun run build:dev` | `cli-dev` | Defaults with a development version stamp |
| `bun run build:dev:full` | `cli-dev` | Defaults plus the curated experimental set used by both Flash wrappers |

Windows adds `.exe`. Both development commands write the same filename. After a custom or minimal development build, run `bun run build:dev:full` to restore the launcher build. Check startup with `./cli-dev --version` or `.\cli-dev.exe --version` on Windows.

## Default features

All builds start with the five entries in `defaultFeatures`.

- `VOICE_MODE`, `CACHED_MICROCOMPACT`, `PROMPT_CACHE_BREAK_DETECTION`, `REACTIVE_COMPACT`
- `TOKEN_BUDGET`

## Full development build

The full build contains 49 distinct flags. These are the 44 additions to the default set in build-script order.

- `AGENT_MEMORY_SNAPSHOT`, `AGENT_TRIGGERS`, `AGENT_TRIGGERS_REMOTE`, `AWAY_SUMMARY`
- `BASH_CLASSIFIER`, `BRIDGE_MODE`, `BUILTIN_EXPLORE_PLAN_AGENTS`, `CCR_AUTO_CONNECT`
- `CCR_MIRROR`, `CCR_REMOTE_SETUP`, `COMPACTION_REMINDERS`, `CONNECTOR_TEXT`
- `EXTRACT_MEMORIES`, `HISTORY_PICKER`, `HOOK_PROMPTS`, `KAIROS_BRIEF`
- `KAIROS_CHANNELS`, `LODESTONE`, `MCP_RICH_OUTPUT`, `MESSAGE_ACTIONS`
- `NATIVE_CLIPBOARD_IMAGE`, `NEW_INIT`, `POWERSHELL_AUTO_MODE`, `QUICK_SEARCH`
- `SHOT_STATS`, `TEAMMEM`, `TREE_SITTER_BASH`, `TREE_SITTER_BASH_SHADOW`
- `ULTRAPLAN`, `ULTRATHINK`, `UNATTENDED_RETRY`, `VERIFICATION_AGENT`
- `AUTO_THEME`, `BG_SESSIONS`, `BUDDY`, `COMMIT_ATTRIBUTION`
- `CONTEXT_COLLAPSE`, `FORK_SUBAGENT`, `MCP_SKILLS`, `MONITOR_TOOL`
- `HISTORY_SNIP`, `RUN_SKILL_GENERATOR`, `TEMPLATES`, `WEB_BROWSER_TOOL`

## What the flags control

- **Workflows.** The [local workflow command](docs/WORKFLOWS.md) runs through [the CLI entry point](src/entrypoints/cli.tsx) in both binaries. The separate upstream `WORKFLOW_SCRIPTS` branch is outside these builds.
- **Providers.** [Flash profiles](docs/FLASH-CACHE.md) select endpoints and capabilities at launch. Compiled cache features cannot force provider retention.
- **Execution.** [Tool scheduling, agent capacity, labels, memory and retries](docs/HARNESS.md#operating-the-harness) use runtime settings. Workflow workers have their own per-run limit.
- **Extensions.** The full build includes `MCP_SKILLS`. Discovery depends on the server’s declared capabilities. See [the fixture matrix](docs/HARNESS.md#implementation-map).
- **Verification.** The optional [coding contract](docs/VERIFICATION_CONTRACT.md) has separate activation and host requirements.
- **Voice.** Recording and transcription have separate dependencies. See [voice mode](README.md#voice-mode).

## Investigating another flag

Search the current source for the exact `feature()` call and follow its imports. Follow [the reconstruction workflow](CONTRIBUTING.md#the-reconstruction-workflow) for a focused build and behavior check. An absent flag may be untested, optional or incomplete.

The [original bundle audit](https://github.com/jennofrie/fexor-code/blob/2df6cc77f419d0d7315e8e65aba0489d7bcfc1f8/FEATURES.md) is historical. Several missing modules listed there have since been implemented. Use the lists above and current source for new work.
