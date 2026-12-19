import { mock } from "bun:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { wrapSpawn } from "../src/utils/ShellCommand.js";
import { handlePromptSubmit } from "../src/utils/handlePromptSubmit.js";
import {
  getCommandQueue,
  inlineMainCommands,
  enqueue,
  resetCommandQueue,
} from "../src/utils/messageQueueManager.js";
import { getActiveAgentForInput } from "../src/state/selectors.js";
import { buildQueryConfig } from "../src/query/config.js";
const ctrl = new AbortController();
const child = new EventEmitter();
const cmd = wrapSpawn(child, ctrl.signal, 3000, {
  spillToDisk: () => {},
  getStdout: async () => "",
  getStderr: () => "",
});
assert.equal(cmd.background("fixture"), true);
ctrl.abort("send-now");
assert.equal(cmd.status, "backgrounded");
child.emit("exit", 0);
assert.equal((await cmd.result).interrupted, false);
assert.equal(buildQueryConfig().gates.streamingToolExecution, true);
process.env.CLAUDE_CODE_DISABLE_STREAMING_TOOL_EXECUTION = "1";
assert.equal(buildQueryConfig().gates.streamingToolExecution, false);
assert.equal(
  getActiveAgentForInput({
    viewingAgentTaskId: "a",
    tasks: { a: { type: "local_agent" } },
  }).type,
  "named_agent"
);
const noop = () => {};
for (const [mode, input, cancel] of [
  ["prompt", "one", false],
  ["prompt", "two", false],
  ["prompt", "draft [Pasted text #1] [Image #2]", false],
  ["prompt", "", false],
  ["bash", "fixture", true],
]) {
  const abortController = new AbortController();
  await handlePromptSubmit({
    helpers: { setCursorOffset: noop, resetHistory: noop, clearBuffer: noop },
    onInputChange: noop,
    setPastedContents: noop,
    queryGuard: { isActive: true },
    commands: [],
    input,
    mode,
    hasInterruptibleToolInProgress: cancel,
    abortController,
    pastedContents: {
      1: { id: 1, type: "text", content: "expanded" },
      2: { id: 2, type: "image", content: "aW1n", mediaType: "image/png" },
    },
  });
  assert.equal(abortController.signal.aborted, false);
}
const queued = getCommandQueue();
assert.deepEqual(
  queued.map((c) => c.value),
  ["one", "two", "draft expanded [Image #2]", "fixture"]
);
assert.equal(queued[2]?.pastedContents?.[2]?.type, "image");
assert.equal(queued[3]?.mode, "bash");
enqueue({ mode: "prompt", value: "after" });
enqueue({ mode: "prompt", value: "/diff" });
enqueue({ mode: "prompt", value: "last" });
assert.deepEqual(
  inlineMainCommands(getCommandQueue()).map((c) => c.value),
  queued.slice(0, 3).map((c) => c.value)
);
const { processQueueIfReady } = await import("../src/utils/queueProcessor.js");
const batches = [];
while (
  processQueueIfReady({
    executeInput: async (items) => {
      batches.push(items);
    },
  }).processed
) {}
assert.deepEqual(
  batches.map((group) => group.map((c) => c.value)),
  [
    ["one", "two", "draft expanded [Image #2]"],
    ["fixture"],
    ["after"],
    ["/diff"],
    ["last"],
  ]
);
assert.equal(batches[0][2].pastedContents[2].type, "image");
// Exercise the real queue consumer through input conversion, including the
// third draft's image. Stop at the model boundary.
const seen = [];
mock.module("../src/utils/processUserInput/processUserInput.js", () => ({
  processUserInput: async (params) => {
    seen.push(params);
    return { messages: [], shouldQuery: false };
  },
}));
await handlePromptSubmit({
  queuedCommands: batches[0],
  helpers: { setCursorOffset: noop, resetHistory: noop, clearBuffer: noop },
  messages: [],
  commands: [],
  getToolUseContext: () => ({}),
  setAbortController: noop,
  setToolJSX: noop,
  setUserInputOnProcessing: noop,
  queryGuard: { reserve: noop, cancelReservation: noop },
  onQuery: () => assert.fail("unexpected query"),
});
assert.equal(seen.length, 3);
assert.equal(seen[2].pastedContents[2].type, "image");
assert.equal(seen[2].skipAttachments, true);
resetCommandQueue();
console.log(
  "PASS: ShellCommand transfer, FIFO draft, pasted text, image, empty draft, shell queue, agent selector, streaming override"
);
