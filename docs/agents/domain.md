# Returning to Fexor Code

Run `git status --short --branch` and `git rev-parse --short HEAD` in the checkout you intend to change. Keep uncommitted work visible. Use [the README](../../README.md) for setup and [the glossary](../../CONTEXT.md) for terminology.

## Which source answers the question?

| Task | Start here | Check |
| --- | --- | --- |
| Launch a profile or diagnose the wrong model | [Flash profiles](../FLASH-CACHE.md), [Unix wrapper](../../fexor-c0de), [Windows wrapper](../../windows/fexor-c0de.cmd) | `bun test scripts/fexorLaunch.test.ts` and the exact command on PATH |
| Check a build or a missing feature | [Build variants](../../FEATURES.md), [build script](../../scripts/build.ts) | `bun run build:dev:full` then `./cli-dev --version`. On Windows use `.\cli-dev.exe --version`. |
| Trace an interactive or headless turn | [Architecture](../ARCHITECTURE.md), [turn loop](../../src/query.ts), [headless engine](../../src/QueryEngine.ts) | [Harness fixtures](../HARNESS.md#implementation-map) cover tools, agent slots, memory, skills, instructions and review |
| Diagnose caching, billing or a stream retry | [Request lifecycle](../ARCHITECTURE.md#flash-request-lifecycle), [repair proxy](../../refuseless-anthropic-proxy.py) | [Offline provider checks](../FLASH-CACHE.md#offline-verification). Distinguish a local replay from a provider cache hit. |
| Resume an interrupted batch | [Workflows](../WORKFLOWS.md), [engine](../../src/services/workflows/engine.ts), [journal](../../src/services/workflows/store.ts) | `bun test src/services/workflows/engine.test.ts`. A model worker can cost money even if its result is unknown. |
| Change the optional coding verifier | [Contract](../VERIFICATION_CONTRACT.md) | `bun test src/services/verification`. Record host isolation errors separately. |
| Triage a GitHub issue | [Tracker](issue-tracker.md) and [labels](triage-labels.md) | Check the actual issue and current labels. |

## Interpreting evidence

- Check the running binary separately from the checkout. Already running CLI and proxy processes retain the code they started with. The [welcome panel](../../src/components/LogoV2/LogoV2.tsx) currently displays **Free Code**.
- The [harness results](../HARNESS.md#workflow-and-recovery-verification) belong to the revision and platform named there. Use synthetic input and loopback servers for local verification. Report what ran, where, and what remains unverified.
- Consult [CHANGELOG.md](../../CHANGELOG.md) for historical decisions. Earlier launcher names, provider defaults and upstream proposals belong to their dated entries. For current behavior check the selected wrapper, build configuration and focused test.
- If a future architecture decision record conflicts with a proposed change, identify the conflict before revising the decision.
