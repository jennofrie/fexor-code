// Standalone, synthetic Messages streams only. No provider client is constructed.
import assert from "node:assert/strict";
import { mock } from "bun:test";
import { APIError } from "@anthropic-ai/sdk";
globalThis.MACRO = { VERSION: "2.1.312", BUILD_TIME: "fixture" };
process.env.NODE_ENV = "development";
process.env.CLAUDE_CODE_ATTRIBUTION_HEADER = "0";
global.fetch = async () => {
  throw Error("offline fixture");
};
let calls = 0,
  replay = false,
  model = "",
  failure = 0;
async function* stream() {
  yield {
    type: "message_start",
    message: {
      id: "fixture",
      role: "assistant",
      model,
      type: "message",
      content: [],
      usage: {
        input_tokens: 100,
        cache_read_input_tokens: 500,
        output_tokens: 0,
      },
    },
  };
  yield {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  };
  yield {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "done" },
  };
  yield { type: "content_block_stop", index: 0 };
  yield {
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: {
      input_tokens: 0,
      cache_read_input_tokens: 800,
      cache_creation_input_tokens: 0,
      output_tokens: 2,
    },
  };
  yield { type: "message_stop" };
}
mock.module("../src/services/api/client.js", () => ({
  CLIENT_REQUEST_ID_HEADER: "fixture",
  getAnthropicClient: async () => ({
    beta: {
      messages: {
        create: () => {
          calls++;
          return {
            withResponse: async () => {
              if (failure)
                throw new APIError(failure, {}, "fixture", new Headers());
              return {
                data: Object.assign(stream(), {
                  controller: new AbortController(),
                }),
                request_id: "offline",
                response: new Response(null, {
                  headers: replay ? { "x-fexor-replay": "1" } : { "x-fexor-request-id":"req_private_12345678" },
                }),
              };
            },
          };
        },
      },
    },
  }),
}));
const { queryModelWithStreaming } =
  await import("../src/services/api/claude.js");
const { flashCosts } = await import("../src/utils/modelCost.js");
const { uncertainGeneration } =
  await import("../src/utils/providerCapabilities.js");
const state = await import("../src/bootstrap/state.js");
const { formatTotalCost } = await import("../src/cost-tracker.js");
(await import("../src/utils/config.js")).enableConfigs();
async function sample() {
  let done = false;
  for await (const item of queryModelWithStreaming({
    messages: [
      { type: "user", message: { role: "user", content: "synthetic" } },
    ],
    systemPrompt: ["fixture"],
    thinkingConfig: { type: "disabled" },
    tools: [],
    signal: new AbortController().signal,
    options: {
      model,
      querySource: "sdk",
      agents: [],
      getToolPermissionContext: async () => ({}),
    },
  })) {
    if (item.type === "stream_event" && item.event.type === "message_stop")
      done = true;
  }
  assert.equal(done, !failure);
}
for (const profile of ["deepseek", "refuseless"]) {
  process.env.FEXOR_PROVIDER = profile;
  process.env.ANTHROPIC_BASE_URL =
    profile === "deepseek"
      ? "http://127.0.0.1:18789"
      : "http://127.0.0.1:18788";
  model =
    profile === "deepseek"
      ? "deepseek-flash[1m]"
      : "deepseek-v4.1-flash-abliterated-fast";
  const peak = flashCosts(model, new Date("2026-12-18T01:00:00Z"));
  const off = flashCosts(model, new Date("2026-12-18T04:00:00Z"));
  const weekend = flashCosts(model, new Date("2026-12-19T01:00:00Z"));
  assert.equal(
    peak?.promptCacheReadTokens,
    profile === "deepseek" ? 0.006 : 0.025
  );
  assert.equal(
    off?.promptCacheReadTokens,
    profile === "deepseek" ? 0.003 : 0.025
  );
  assert.deepEqual(off, weekend);
  const start = state.getTotalCacheReadInputTokens(),
    cost = state.getTotalCostUSD();
  failure = 0;
  calls = 0;
  replay = false;
  await sample();
  assert.equal(state.getTotalInputTokens(), 0);
  assert.equal(state.getTotalCacheReadInputTokens() - start, 800);
  const charged = state.getTotalCostUSD();
  const tier = flashCosts(model)!;
  assert.ok(
    Math.abs(
      charged -
        cost -
        (800 * tier.promptCacheReadTokens + 2 * tier.outputTokens) / 1e6
    ) < 1e-12
  );
  replay = true;
  await sample();
  assert.equal(state.getTotalCostUSD(), charged);
  assert.equal(state.getTotalCacheReadInputTokens() - start, 800);
  assert.match(formatTotalCost(), /100.0% input cached/);
  assert.match(formatTotalCost(), /…12345678: 800 cached, 0 fresh, 2 out/);
  assert.doesNotMatch(formatTotalCost(), /req_private/);
  assert.match(formatTotalCost(), /2 out \(local replay\)/);
  for (failure of [404, 408, 500, 502, 503, 504, 524]) {
    const before = calls;
    await sample();
    assert.equal(calls - before, 1);
  }
  assert.equal(uncertainGeneration(429, null), false);
  assert.equal(uncertainGeneration(undefined, null, "ECONNRESET"), true);
  assert.equal(uncertainGeneration(undefined, null, "ECONNREFUSED"), false);
  console.log(
    "PASS",
    profile,
    "final 800 cached / 0 uncached, zero duplicate replay cost, 7 errors with no repeated SDK call"
  );
}
