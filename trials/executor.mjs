// Standalone Bun experiment. Run in its own process because mock.module is global.
import { mock } from "bun:test";
import assert from "node:assert/strict";

let active = 0,
  peak = 0,
  completed = 0,
  wrote = false;
const starts = [];
mock.module("../src/services/tools/toolExecution.js", () => ({
  async *runToolUse(block) {
    const write = block.name === "WriteFixture";
    if (write) {
      assert.equal(active, 0);
      assert.equal(completed, 12);
      assert.equal(wrote, false);
    } else if (block.id === "after") {
      assert.equal(wrote, true);
    } else {
      assert.equal(wrote, false);
    }
    starts.push(block.id);
    peak = Math.max(peak, ++active);
    await Bun.sleep(6 + block.id.length);
    active--;
    completed++;
    if (write) wrote = true;
    yield {
      message: {
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: block.id, content: "OK" },
          ],
        },
      },
    };
  },
}));
mock.module("../src/utils/messages.js", () => ({
  createUserMessage: (message) => ({ type: "user", message }),
  REJECT_MESSAGE: "interrupted",
  withMemoryCorrectionHint: (text) => text,
}));
mock.module("../src/Tool.js", () => ({
  findToolByName: (tools, name) => tools.find((t) => t.name === name),
}));
const { runTools } = await import("../src/services/tools/toolOrchestration.js");
const { StreamingToolExecutor } =
  await import("../src/services/tools/StreamingToolExecutor.js");
const tools = ["ReadFixture", "WriteFixture"].map((name) => ({
  name,
  isConcurrencySafe: () => name === "ReadFixture",
  inputSchema: { safeParse: (data) => ({ success: true, data }) },
}));
const read = (id) => ({ type: "tool_use", id, name: "ReadFixture", input: {} });
const blocks = [
  ...Array.from({ length: 12 }, (_, i) => read("r" + i)),
  { ...read("write"), name: "WriteFixture" },
  read("after"),
];
const assistant = { uuid: "fixture", message: { content: blocks } };
let deviations = 0;
const { getMaxToolUseConcurrency } =
  await import("../src/services/tools/toolConcurrency.js");
delete process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY;
assert.equal(getMaxToolUseConcurrency(), 10);
for (const invalid of ["0", "-1", "2.3", "2x", "Infinity", ""]) {
  process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY = invalid;
  assert.equal(getMaxToolUseConcurrency(), 10);
}
for (const cap of [1, 2, 4, 10]) {
  for (const mode of ["batch", "stream"]) {
    process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY = String(cap);
    starts.length = active = peak = completed = 0;
    wrote = false;
    let ids = new Set();
    const ctx = {
      options: { tools },
      abortController: new AbortController(),
      setInProgressToolUseIDs: (fn) => {
        ids = fn(ids);
      },
    };
    const unexpected = () => {
      throw new Error("Fixture dispatcher expected");
    };
    const e = new StreamingToolExecutor(tools, unexpected, ctx);
    if (mode === "stream") for (const b of blocks) e.addTool(b, assistant);
    const events =
      mode === "batch"
        ? runTools(blocks, [assistant], unexpected, ctx)
        : e.getRemainingResults();
    const results = [];
    for await (const { message } of events) {
      if (message) results.push(message.message.content[0].tool_use_id);
    }
    const expected = blocks.map((b) => b.id).sort();
    assert.deepEqual(starts.sort(), expected);
    assert.deepEqual(results.sort(), expected);
    assert.equal(ids.size, 0);
    assert.equal(active, 0);
    if (peak !== cap) deviations++;
    console.log(
      JSON.stringify({
        mode,
        cap,
        peak,
        results: results.length,
        barrier: "ok",
      })
    );
  }
}
console.log(JSON.stringify({ deviations }));
if (deviations) process.exitCode = 1;
