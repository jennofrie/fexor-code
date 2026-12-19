# AGENTS.md — Fexor Code workspace guide

Workspace guidance for coding agents. See [CLAUDE.md](CLAUDE.md) for the coding discipline and [README.md](README.md) for setup.

## Current checkout

Fexor Code is Profexor’s Bun/TypeScript terminal harness. The repository is `jennofrie/fexor-code`. The command `fexor-c0de` uses a zero and defaults to Refuseless Fast. `fexor-c0de deepseek` selects official DeepSeek. Direct legacy launchers default to DeepSeek.

Read the [project map](docs/agents/domain.md) when picking up a task. It links each subsystem to its code and tests. Use [README.md](README.md) for installation and [FEATURES.md](FEATURES.md) for build membership. The version in `package.json` identifies the fork’s release line. Use the Git revision to identify a checkout.

## Build & run

| Task           | Command                                     |
| -------------- | ------------------------------------------- |
| Install deps   | `bun install --frozen-lockfile`                               |
| Stable build   | `bun run build` → `./cli` (5 default flags) |
| Full dev build | `bun run build:dev:full` → `./cli-dev`      |
| Custom flags   | `bun run ./scripts/build.ts --feature=FLAG` |

The Flash wrappers run the full development build. Binaries are git-ignored.

## Orientation

- Entry: `src/entrypoints/cli.tsx` → `src/main.tsx` → `src/setup.ts` → `src/screens/REPL.tsx`
- Turn loop: `src/query.ts` / `src/QueryEngine.ts`
- Registries: `src/commands.ts`, `src/tools.ts`, `src/tasks.ts`
- `feature('NAME')` is a compile-time `bun:bundle` macro chosen by `scripts/build.ts`.

## Reconstructing a broken flag

Read the `feature('X')`-gated call sites for exact exports/signatures, write the
minimal matching file(s), verify with `bun run ./scripts/build.ts --dev --feature=X`,
resolve cascading siblings, then add the flag to `fullExperimentalFeatures` in
`scripts/build.ts`. Full guide: [CONTRIBUTING.md](CONTRIBUTING.md).

## Conventions

- Conventional Commits. ESM with `.js` specifiers; tools via `buildTool`; Zod v4.
- Simplicity first; surgical changes; match existing style.
- No telemetry, no callbacks home. Never commit `.env*`, keys, or tokens.
- Do not commit `tmp/`, `.env*`, or `graphify-out/`.
- Launchers and profile settings are documented in [Flash profiles](docs/FLASH-CACHE.md). Unix uses `fexor-launch.sh` and Windows uses `windows/launch-deepseek.ps1`. The Unix launcher appends `prompts/autonomy-system-prompt.md` by default. For launcher changes run `bun test scripts/fexorLaunch.test.ts`.

---

Maintained by **Profexor**.
