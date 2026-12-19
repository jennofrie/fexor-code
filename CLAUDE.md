# CLAUDE.md — Fexor Code workspace guide

Guidance for AI coding agents (Claude Code and others) working in this repository.
For humans, start with [README.md](README.md).

## Current checkout

Fexor Code is Profexor’s Bun/TypeScript terminal harness. The repository is `jennofrie/fexor-code`. The command `fexor-c0de` uses a zero and defaults to Refuseless Fast. `fexor-c0de deepseek` selects official DeepSeek. Direct legacy launchers default to DeepSeek.

Read the [project map](docs/agents/domain.md) when picking up a task. It links each subsystem to its code and tests. Use [README.md](README.md) for installation and [FEATURES.md](FEATURES.md) for build membership. The version in `package.json` identifies the fork’s release line. Use the Git revision to identify a checkout.

## Build & run

| Task            | Command                                                         |
| --------------- | --------------------------------------------------------------- |
| Install deps    | `bun install --frozen-lockfile`                                                   |
| Stable build    | `bun run build` → `./cli` (5 default flags)                     |
| Full dev build  | `bun run build:dev:full` → `./cli-dev` (curated flags) |
| Custom flags    | `bun run ./scripts/build.ts --feature=FLAG`                     |
| Run from source | `bun run dev`                                                   |

The Flash wrappers run the full development build. Binaries (`cli`, `cli-dev`, `dist/`) are git-ignored.
Builds write each executable to a same-directory temporary file, set its mode,
and atomically rename it over the destination only after a successful bundle.
An interrupted or failed rebuild therefore leaves the prior runnable binary in
place; already-running sessions continue using their open executable image.

## Architecture (orientation)

- **Entry**: `src/entrypoints/cli.tsx` → `src/main.tsx` (bootstrap) → `src/setup.ts` → `src/screens/REPL.tsx`
- **Turn loop**: `src/query.ts` / `src/QueryEngine.ts`
- **Registries**: `src/commands.ts` (slash commands), `src/tools.ts` (tools), `src/tasks.ts` (background tasks)
- **Feature flags**: `feature('NAME')` is a compile-time `bun:bundle` macro; `scripts/build.ts` selects which flags compile in. Full map in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Reconstructing a broken flag

The snapshot is missing source files for many flags. To restore one: read the
`feature('X')`-gated call sites for the exact exports/signatures, write the
minimal file(s) to match, verify with `bun run ./scripts/build.ts --dev --feature=X`,
resolve any cascading missing siblings, then add the flag to
`fullExperimentalFeatures` in `scripts/build.ts`. Full guide: [CONTRIBUTING.md](CONTRIBUTING.md).

## Coding discipline

Behavioral guidelines to reduce common mistakes. For trivial tasks, use judgment.

### 1. Think before coding

State assumptions explicitly; if uncertain, ask. Present multiple interpretations
rather than silently picking one. If a simpler approach exists, say so.

### 2. Simplicity first

Minimum code that solves the problem. No features beyond what was asked, no
single-use abstractions, no speculative configurability, no error handling for
impossible cases. If 200 lines could be 50, rewrite it.

### 3. Surgical changes

Touch only what you must. Don't "improve" adjacent code or refactor what isn't
broken. Match existing style. Remove only the orphans your own change created;
mention pre-existing dead code rather than deleting it unprompted.

### 4. Goal-driven execution

Turn tasks into verifiable goals ("add validation" → "write tests for invalid
inputs, then make them pass"). For multi-step work, state a brief plan with a
verify step for each.

## Conventions

- Conventional Commits (`feat:`, `fix:`, `chore:`, `docs:`).
- ESM with `.js` import specifiers resolving to `.ts`/`.tsx`; tools via `buildTool`; Zod v4.
- No telemetry, no callbacks home. Never commit `.env*`, keys, tokens, or `tmp/`.
- Launchers and profile settings are documented in [Flash profiles](docs/FLASH-CACHE.md). Unix uses `fexor-launch.sh` and Windows uses `windows/launch-deepseek.ps1`. The Unix launcher appends `prompts/autonomy-system-prompt.md` by default. For launcher changes run `bun test scripts/fexorLaunch.test.ts`.

## Agent skills

- For issues and pull requests, see [issue tracker](docs/agents/issue-tracker.md). Check [triage labels](docs/agents/triage-labels.md) before assigning a role.
- For domain terms, see [CONTEXT.md](CONTEXT.md). For module boundaries, consult [the architecture guide](docs/ARCHITECTURE.md) and [dependency rules](.dependency-cruiser.cjs). Compare graph results against the same base after builds finish.


---

Maintained by **Profexor**.
