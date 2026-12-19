# Contributing to Fexor Code

Start with the [project map](docs/agents/domain.md) to locate the active launcher, subsystem and tests. Check the exact revision and keep changes focused on the task.

## Testing harness changes

On Ubuntu, run `./trials/check.sh`, `./trials/check-diff.sh` and `./trials/check.sh --suite` from the project root with Bun on PATH. See the [fixture matrix](docs/HARNESS.md) for coverage, the known host-dependent failure and build checks. Keep fixtures synthetic. Add assertions for observed regressions and report the full suite exit status separately.

## Getting set up

```bash
git clone https://github.com/jennofrie/fexor-code.git fexor-c0de
cd fexor-c0de
bun install --frozen-lockfile
bun run build:dev:full
./cli-dev --version
```

On Windows, check `.\cli-dev.exe --version`. The Flash wrappers use the full development build. `bun run build` updates the stable binary separately. Cross-compiling with `FEXOR_BUILD_TARGET=bun-linux-arm64 bun run build:dev:full` produces `cli-dev-bun-linux-arm64` without replacing the host binary.

For provider or proxy changes, rerun the [offline checks](docs/FLASH-CACHE.md#offline-verification). Check a successful stream, an interrupted stream, malformed JSON, replay accounting and both profile routes. Use synthetic input and loopback servers. Keep actual credentials and private session data out of fixtures.

## The reconstruction workflow

Some optional branches refer to modules missing from the source snapshot. The [build guide](FEATURES.md) lists the flags in each build.

1. Locate the gated imports and consumers in the current checkout. Check whether another path already implements the requested behavior.
2. Match the required exports and call signatures. Cover the intended behavior and failure cases with a focused fixture.
3. In a disposable checkout, run `bun run ./scripts/build.ts --dev --feature=YOUR_FLAG`. This writes `cli-dev` with the default set plus the requested flag. A successful bundle establishes import resolution only.
4. For a feature intended for the full build, update `fullExperimentalFeatures` in `scripts/build.ts` and the [build guide](FEATURES.md).
5. Run `bun run build:dev:full`, check `./cli-dev --version` and run the focused fixture. Finish builds before comparing TypeScript or dependency graphs because bundling temporarily creates import shims.

## Conventions

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/) — `feat:`, `fix:`, `chore:`, `docs:`, `refactor:`.
- **Style:** match the surrounding file. ESM with `.js` import specifiers that resolve to `.ts`/`.tsx`. Tools via `buildTool` (`src/Tool.ts`); commands via the local `Command` type; schemas via Zod v4.
- **Surgical changes:** touch only what the task requires; don't refactor adjacent code or remove pre-existing dead code unless asked.
- **No telemetry, no callbacks home.** Don't reintroduce outbound analytics.

## Pull requests

1. Fork → `git checkout -b feat/my-flag`.
2. Keep the diff focused; update `FEATURES.md` / `CHANGELOG.md` if you restore a flag.
3. Confirm `bun run build:dev:full` is green and the binary boots.
4. Open a PR using the template; describe what you reconstructed and how you verified it.

## Security

Keep `.env*`, API keys and tokens out of commits, fixtures and logs. See [SECURITY.md](SECURITY.md).

---

Maintained by **Profexor**.
