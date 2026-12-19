import assert from "node:assert/strict";
import { mock } from "bun:test";
import { PassThrough } from "node:stream";
import React from "react";
let active = 0,
  peak = 0,
  n = 0;
const fail = process.argv[2] === "fail";
mock.module("../src/utils/gitDiff.js", () => ({
  fetchGitDiff: async () => {
    if (fail) throw Error("fixture");
    return { stats: null, perFileStats: new Map() };
  },
  fetchGitDiffHunks: async () => {
    ++n;
    peak = Math.max(peak, ++active);
    await Bun.sleep(100);
    --active;
    return new Map();
  },
}));
const { useDiffData } = await import("../src/hooks/useDiffData.js");
const { render, Text } = await import("../src/ink.js");
function Probe() {
  useDiffData(20);
  return <Text>ok</Text>;
}
const stdout = Object.assign(new PassThrough(), {
  columns: 80,
  rows: 24,
  isTTY: true,
});
stdout.resume();
const stdin = Object.assign(new PassThrough(), {
  isTTY: true,
  setRawMode() {},
  ref() {},
  unref() {},
});
const app = await render(<Probe />, {
  stdout,
  stdin,
  patchConsole: false,
  exitOnCtrlC: false,
});
await Bun.sleep(320);
app.unmount();
app.cleanup();
stdin.destroy();
stdout.destroy();
assert.ok(n >= 2);
assert.equal(peak, 1);
console.log("statsFail", fail, "hunk calls", n, "peak", peak);
