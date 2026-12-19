import assert from "node:assert/strict";
globalThis.MACRO = { VERSION: "2.1.312", BUILD_TIME: "fixture" };
process.env.NODE_ENV = "development";
import { mock } from "bun:test";
global.fetch = async () => {
  throw Error("no network");
};
let sent: any[] = [];
let controller;
let resetAfterTool = false;
async function* interrupted() {
  yield {
    type: "message_start",
    message: {
      id: "fixture",
      role: "assistant",
      model: "deepseek-flash",
      type: "message",
      content: [],
      usage: { input_tokens: 1, output_tokens: 0 },
    },
  };
  yield {
    type: "content_block_start",
    index: 0,
    content_block: {
      type: "tool_use",
      id: "tool_fixture",
      name: "Example",
      input: {},
    },
  };
  yield {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: "{}" },
  };
  yield { type: "content_block_stop", index: 0 };
  throw Error("fixture stream reset");
}
mock.module("../src/services/api/client.js", () => ({
  CLIENT_REQUEST_ID_HEADER: "fixture",
  getAnthropicClient: async () => ({
    beta: {
      messages: {
        create: (params: any) => ({
          withResponse: async () => {
            sent.push(JSON.parse(JSON.stringify(params)));
            if (resetAfterTool)
              return {
                data: Object.assign(interrupted(), {
                  controller: new AbortController(),
                }),
                request_id: "offline",
                response: new Response(),
              };
            controller.abort();
            throw Error("fixture capture");
          },
        }),
      },
    },
  }),
}));
const { queryModelWithStreaming } =
  await import("../src/services/api/claude.js");
const { isToolSearchEnabledOptimistic } =
  await import("../src/utils/toolSearch.js");
(await import("../src/utils/config.js")).enableConfigs();
const tool = (name: string, isMcp: boolean) => ({
  name,
  isMcp,
  prompt: async () => "lookup",
  inputJSONSchema: { type: "object", properties: {} },
});
const history = [
  { type: "user", message: { role: "user", content: "start" } },
  {
    type: "assistant",
    message: {
      role: "assistant",
      id: "msg1",
      content: [
        {
          type: "tool_use",
          name: "ToolSearch",
          id: "call1",
          input: { query: "alpha" },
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
          tool_use_id: "call1",
          content: [{ type: "tool_reference", tool_name: "mcp__x__alpha" }],
        },
      ],
    },
  },
];
for (const [label, url, provider, model, kill, override] of [
  [
    "launcher direct",
    "api.deepseek.com",
    "deepseek",
    "deepseek-flash[1m]",
    1,
    "",
  ],
  ["launcher proxy", "127.0.0.1:8789", "deepseek", "deepseek-flash[1m]", 1, ""],
  [
    "launcher override",
    "127.0.0.1:8789",
    "deepseek",
    "deepseek-flash[1m]",
    1,
    "true",
  ],
  ["direct alone", "api.deepseek.com", "", "deepseek-flash", 0, ""],
  ["proxy alone", "127.0.0.1:8789", "deepseek", "deepseek-flash", 0, ""],
  ["pro", "api.deepseek.com", "", "deepseek-v4-pro", 0, ""],
  ["beta opt out", "api.deepseek.com", "deepseek", "deepseek-flash", 1, ""],
  ["pro short", "api.deepseek.com", "", "deepseek-pro", 0, ""],
  ["unknown", "example.invalid", "", "other", 0, ""],
  ["explicit on", "example.invalid", "", "other", 0, "true"],
  ["explicit off", "api.deepseek.com", "", "deepseek-flash", 0, "false"],
]) {
  Object.assign(process.env, {
    ANTHROPIC_BASE_URL: (url.startsWith("127") ? "http://" : "https://") + url,
    FEXOR_PROVIDER: provider,
    FEXOR_FLASH_TOOL_SEARCH: label.startsWith("launcher") ? "1" : "",
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: String(kill),
    ENABLE_TOOL_SEARCH: override,
    CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1",
  });
  const tools = [
    ...(isToolSearchEnabledOptimistic() ? [tool("ToolSearch", false)] : []),
    tool("mcp__x__alpha", true),
    tool("mcp__x__beta", true),
  ];
  const results = [],
    schemas = [];
  for (const messages of [
    history.slice(0, 1),
    history,
    JSON.parse(JSON.stringify(history)),
  ]) {
    controller = new AbortController();
    sent = [];
    try {
      for await (const _ of queryModelWithStreaming({
        messages,
        systemPrompt: ["fixture"],
        thinkingConfig: { type: "disabled" },
        tools,
        signal: controller.signal,
        options: {
          model,
          querySource: "sdk",
          agents: [],
          getToolPermissionContext: async () => ({}),
        },
      })) {
      }
    } catch {
      assert.ok(sent.length, "request did not reach the offline capture");
    }
    const r = sent[0];
    assert.ok(r, label);
    const expected = label.startsWith("launcher") || label.endsWith("alone");
    if (expected) {
      assert.deepEqual(
        r.tools.map((t) => [t.name, !!t.defer_loading]),
        [
          ["ToolSearch", false],
          ["mcp__x__alpha", true],
          ["mcp__x__beta", true],
        ]
      );
      assert.equal(
        JSON.stringify(r.messages).includes("tool_reference"),
        messages.length > 1
      );
    } else if (label !== "explicit on") {
      assert.ok(
        !r.tools.some((t) => t.defer_loading || t.name === "ToolSearch")
      );
      assert.ok(!JSON.stringify(r.messages).includes("tool_reference"));
    } else assert.ok(r.tools.some((t) => t.name === "ToolSearch"));
    if (url !== "example.invalid")
      assert.ok(
        !JSON.stringify([r.messages, r.system, r.tools]).includes(
          "cache_control"
        )
      );

    schemas.push(JSON.stringify(r.tools));
    results.push(
      r.tools
        .map((t) => t.name.split("__").at(-1) + (t.defer_loading ? "*" : ""))
        .join(",") +
        " refs=" +
        JSON.stringify(r.messages).includes("tool_reference") +
        " cache=" +
        JSON.stringify(r.messages).includes("cache_control")
    );
  }
  assert.equal(schemas[1], schemas[2]);
  assert.equal(results[1], results[2]);
  console.log(
    label,
    results[0],
    "=>",
    results[1],
    "repeatEqual",
    results[1] === results[2],
    "sameTools",
    schemas[1] === schemas[2]
  );
}

// Reset the SDK stream after a complete native tool block. The fallback
// switch is deliberately absent so this exercises the dispatch guard.
delete process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK;
sent = [];
controller = new AbortController();
resetAfterTool = true;
let dispatched = false,
  checked = 0,
  fallbacks = 0;
for await (const msg of queryModelWithStreaming({
  messages: history.slice(0, 1),
  systemPrompt: ["fixture"],
  thinkingConfig: { type: "disabled" },
  tools: [tool("Example", false)],
  signal: controller.signal,
  options: {
    model: "deepseek-flash",
    querySource: "sdk",
    agents: [],
    getToolPermissionContext: async () => ({}),
    hasDispatchedTools: () => {
      checked++;
      return dispatched;
    },
    onStreamingFallback: () => {
      fallbacks++;
      controller.abort();
    },
  },
})) {
  if (
    msg.type === "assistant" &&
    msg.message.content.some((item) => item.type === "tool_use")
  )
    dispatched = true;
}
assert.ok(dispatched);
assert.ok(checked > 0);
assert.equal(fallbacks, 0);
assert.equal(sent.length, 1);
console.log(
  "PASS: reset after a native tool block reached the dispatch guard with one SDK request and zero fallbacks"
);
