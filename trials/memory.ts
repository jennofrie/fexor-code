import assert from "node:assert/strict";
import { mock } from "bun:test";
const sm = await import("../src/services/SessionMemory/sessionMemory.js");
const u = await import("../src/services/SessionMemory/sessionMemoryUtils.js");
let hook,
  attempt = 0;
mock.module("../src/utils/hooks/postSamplingHooks.js", () => ({
  registerPostSamplingHook: (fn) => {
    hook = fn;
  },
}));
mock.module("../src/services/compact/autoCompact.js", () => ({
  isAutoCompactEnabled: () => true,
}));
mock.module("../src/utils/tokens.js", () => ({
  tokenCountWithEstimation: () => 15000,
  getTokenUsage: () => undefined,
}));
mock.module("../src/utils/permissions/filesystem.js", () => ({
  getSessionMemoryDir: () => process.env.TMPDIR + "/probe",
  getSessionMemoryPath: () => process.env.TMPDIR + "/probe/mem.md",
}));
mock.module("../src/tools/FileReadTool/FileReadTool.js", () => ({
  FileReadTool: {
    call: async () => ({ data: { type: "text", file: { content: "" } } }),
  },
}));
mock.module("../src/services/SessionMemory/prompts.js", () => ({
  loadSessionMemoryTemplate: async () => "fixture",
  buildSessionMemoryUpdatePrompt: async () => "fixture",
}));
mock.module("../src/utils/forkedAgent.js", () => ({
  createCacheSafeParams: () => ({}),
  createSubagentContext: () => ({ readFileState: new Map() }),
  runForkedAgent: async () => {
    attempt++;
    if (attempt === 1) throw Error("write rejected");
    return {
      messages: [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                name: "Edit",
                id: "edit1",
                input: { file_path: process.env.TMPDIR + "/probe/mem.md" },
              },
            ],
          },
        },
        {
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                is_error: attempt === 2,
                tool_use_id: "edit1",
                content: "fixture write failed",
              },
            ],
          },
        },
      ],
      totalUsage: {},
    };
  },
}));
sm.initSessionMemory();
for (const uuid of ["throw", "error-result", "retry", "disabled"]) {
  if (uuid === "disabled") {
    process.env.CLAUDE_CODE_DISABLE_SESSION_MEMORY = "1";
    u.resetSessionMemoryState();
  }
  const ctx = {
    querySource: "repl_main_thread",
    messages: [
      {
        uuid,
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "fixture" }],
        },
      },
    ],
    toolUseContext: {},
  };
  let result = "resolved";
  try {
    await hook(ctx);
  } catch (e) {
    result = e.message;
  }
  const clear = await Promise.race([
    u.waitForSessionMemoryExtraction().then(() => true),
    Bun.sleep(60).then(() => false),
  ]);
  assert.equal(clear, true);
  assert.equal(
    u.getLastSummarizedMessageId(),
    uuid === "retry" ? "retry" : undefined
  );
  assert.equal(u.hasMetUpdateThreshold(15000), uuid !== "retry");
  assert.equal(attempt, uuid === "throw" ? 1 : uuid === "error-result" ? 2 : 3);
  console.log(uuid, result, attempt, clear, u.getLastSummarizedMessageId());
}
