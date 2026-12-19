import assert from "node:assert/strict";
import { mock } from "bun:test";
let calls = 0,
  active = 0,
  peak = 0;
mock.module("../src/services/tools/toolExecution.js", () => ({
  async *runToolUse(b) {
    ++calls;
    peak = Math.max(peak, ++active);
    await Bun.sleep(30);
    active--;
    if (mode === "throw") throw Error("fixture");
    if (mode === "empty") return;
    const outcome = {
      message: {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: b.id, content: "ok" }],
        },
      },
    };
    yield outcome;
    if (mode === "double") yield outcome;
    if (mode === "late") {
      ctx.abortController.abort("cancel");
      yield { message: { type: "progress" } };
    }
  },
}));
mock.module("../src/utils/messages.js", () => ({
  createUserMessage: (message) => ({ type: "user", message }),
  REJECT_MESSAGE: "interrupted",
  withMemoryCorrectionHint: (x) => x,
}));
mock.module("../src/Tool.js", () => ({
  findToolByName: (ts, n) => ts.find((t) => t.name === n),
}));
const { StreamingToolExecutor: E } =
  await import("../src/services/tools/StreamingToolExecutor.js");
const tools = ["W", "R"].map((name) => ({
  name,
  isConcurrencySafe: () => name === "R",
  inputSchema: { safeParse: (data) => ({ success: true, data }) },
}));
const b = (id, name = "W") => ({ type: "tool_use", name, id, input: {} });
const a = { uuid: "fixture", message: { content: [b("w")] } };
process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY = "1";
let ids = new Set();
const ctx = {
  options: { tools },
  abortController: new AbortController(),
  setInProgressToolUseIDs: (fn) => {
    ids = fn(ids);
  },
};
const make = () => new E(tools, () => {}, ctx);
const collect = async (e) => {
  const out = [];
  for await (const r of e.getRemainingResults()) {
    if (r.message.type === "progress") continue;
    const result = r.message.message.content[0];
    if (mode === "late") assert.equal(result.content, "ok");
    if (mode === "empty" || mode === "throw")
      assert.equal(result.is_error, true);
    out.push(result.tool_use_id);
  }
  return out;
};
const [x, y] = [make(), make()];
const mode = process.argv[2];
x.addTool(b("w"), a);
if (mode === "unknown") x.addTool(b("missing", "Unknown"), a);
if (mode === "repeat") x.addTool(b("w"), a);
if (mode === "fallback") assert.equal(x.hasDispatchedTools(), true);
if (mode === "aggregate") y.addTool(b("other"), a);
if (mode === "abort") {
  x.addTool(b("queued", "R"), a);
  ctx.abortController.abort("cancel");
}
console.log("starting", mode);
const out = await Promise.all([collect(x), collect(y)]);
await Bun.sleep(50);
console.log(JSON.stringify({ mode, calls, peak, out, pending: ids.size }));

assert.equal(calls, mode === "aggregate" ? 2 : 1);
assert.equal(ids.size, 0);
assert.deepEqual(
  out[0],
  mode === "abort"
    ? ["w", "queued"]
    : mode === "unknown"
      ? ["w", "missing"]
      : ["w"]
);
assert.equal(peak, mode === "aggregate" ? 2 : 1);
