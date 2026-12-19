# Resumable Flash workflows

Use a workflow when many independent inputs need the same analysis. Each model worker receives one instruction and one item. It runs the installed CLI in print mode with an empty built-in tool list, strict MCP configuration, slash commands off, session memory extraction off and one turn. The CLI retains normal launch instructions and provider selection. Existing startup hooks and project context can still run or affect results. Use trusted workspaces. This mode provides no OS sandbox.

## Try a local plan for free

From the repository after a full development build, run

```sh
./cli-dev workflow run trials/workflow-local.json --no-session-persistence
```

Expect one string, `src/a.ts, src/b.ts`, and zero workers. Names in the plan are plain strings. The runner never opens them as source files. On Windows use `.\cli-dev.exe`.

## Run a model plan

The example below starts two workers on a successful first pass. Transport retries can increase the request count. Save it as `review.json` only if you intend to send the items to the selected provider. Use `fexor-c0de deepseek workflow …` for official Flash or `fexor-c0de refuseless workflow …` for Refuseless Fast.

```json
{
  "version": 1,
  "id": "release-notes",
  "revision": "release-1",
  "maxAttempts": 4,
  "items": ["Cache counters preserve final zeroes", "Workers reuse confirmed results"],
  "steps": [
    {"op": "unique"},
    {"op": "map", "prompt": "Write one concise release note for the following change."},
    {"op": "join", "separator": "\n"}
  ]
}
```

```sh
fexor-c0de workflow run review.json
fexor-c0de workflow status review.json
fexor-c0de workflow resume review.json
```

Use the same profile, working directory and plan on resume. `run` refuses to overwrite an existing ID. `status` lists the last recorded run and task states without reading result bodies. Slots are zero-based stage/item pairs. Progress goes to stderr. The final JSON on stdout includes started, completed, reused, peak, ordered items and the sum of available successful worker cost estimates for this invocation. A failed or stopped worker can still have incurred charges.

## Control execution

| Control | Behavior |
| --- | --- |
| `filter`, `unique`, `take`, `join` | Case-sensitive substring `contains`, first occurrence, first `count` items or concatenation with `separator`. Empty stages stop the pipeline. |
| `map` | One worker per remaining item. Optional `"format":"json"` requires a JSON object or array in the answer. Supply the output instruction yourself. Plain text is the default. A later map waits for all earlier results. |
| `FEXOR_WORKFLOW_CONCURRENCY` | Default 4, range 1–16 per run. Other Fexor sessions have independent limits. Below 512 MiB reported free memory, extra lanes retire before taking new work. |
| `FEXOR_WORKFLOW_STAGGER_MS` | Default 0. Delay additional workers in each map stage until the first completion or the configured delay, at most 5000 ms. No extra warming call. Timing alone cannot prove a provider hit. |
| `maxAttempts` | Lifetime ceiling of 1–1000 worker starts, including retries on resume. Leave room for interrupted work. Each stage must fit the remaining budget. The ceiling excludes internal transport retries and supplies no dollar limit. |
| `--no-session-persistence` | Only on `run`. Keep workflow data in memory. Restart recovery is unavailable. |

Version 1 accepts up to 1 MiB of JSON, 1–1000 items, 1–32 stages, and IDs matching `^[a-z][a-z0-9_-]{0,47}$`. An initial item or prompt is limited to 32,768 characters. Each mapped item is limited to 128 KiB and each validated answer to 64 KiB. A worker has five minutes to finish and 1 MiB of raw stdout. Unknown fields and operators fail validation.

## Recover after an interruption

1. Ctrl+C cancels the current run. After a crash, inspect `status` and confirm old workers have exited. A provider can keep processing after the local client stops.
2. Resume reuses completed results after checking the plan, revision, workspace, launch profile, model, options and per-item result digest. Missing or corrupted confirmed results stop the run. A changed plan needs a new ID.
3. If any worker started without a confirmed result, check provider usage. Only then use `fexor-c0de workflow resume review.json --retry-unknown` if you accept another possible charge. Other confirmed results are still reused. Workflow workers always use conservative recovery.
4. Change the ID and revision when account, hook behavior, external inputs, instructions or other implicit context changes. The journal does not fingerprint credentials or every working-tree file. A full account switch behind an unchanged profile cannot be inferred locally.

Each profile stores SQLite files under `$CLAUDE_CONFIG_DIR/workflows/<workspace hash>/`. They contain plaintext answers, checksums and attempt states. A separate owner lock prevents simultaneous runs for the same ID. Keep the files local. After all workers exit, remove the chosen ID's database and owner file together to discard saved results. There is no automatic expiry. Avoid storing sensitive outputs by choosing in-memory mode.

The runner only supports bounded data transforms and single-turn analysis. It cannot replay writes, restore a provider's KV cache, continue a partially decoded token stream, execute arbitrary JavaScript or coordinate multiple computers.

## Reproduce

```sh
bun test src/services/workflows/engine.test.ts
bun run build:dev:full
python3 -B trials/workflow_loopback.py
```

The Python fixture requires the Unix launcher and zsh. It uses temporary homes, dummy credentials and loopback servers, with a localhost-only outbound sandbox on macOS. The restart test interrupts at 45 of 64 completed items. A separate test kills a writer process after one confirmed and one unconfirmed item. These tests exercise scheduling and journal recovery. They do not estimate live inference speed or savings.
