import { mock } from "bun:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import React from "react";

const hunk = {
  oldStart: 1,
  oldLines: 0,
  newStart: 1,
  newLines: 1,
  lines: ["+Panel content"],
};
const git = {
  files: [
    {
      path: "guide.md",
      linesAdded: 1,
      linesRemoved: 0,
      isBinary: false,
      isLargeFile: false,
      isTruncated: false,
    },
  ],
  stats: { filesCount: 1, linesAdded: 1, linesRemoved: 0 },
  loading: false,
  hunks: new Map([["guide.md", [hunk]]]),
};
for (let i = 2; i <= 7; i++)
  git.files.push({ ...git.files[0]!, path: "file" + i + ".md" });
git.stats.filesCount = git.files.length;
let attached = "";
mock.module("../src/hooks/useDiffData.js", () => ({ useDiffData: () => git }));
mock.module("../src/hooks/useTurnDiffs.js", () => ({ useTurnDiffs: () => [] }));

const { DiffPanel } = await import("../src/components/diff/DiffPanel.js");
const { render } = await import("../src/ink.js");
const { default: instances } = await import("../src/ink/instances.js");
const { cellAt } = await import("../src/ink/screen.js");
const { AppStoreContext, getDefaultAppState } =
  await import("../src/state/AppState.js");
const state = getDefaultAppState();
const store = { getState: () => state, subscribe: () => () => {} };
const stdout = Object.assign(new PassThrough(), {
  columns: 120,
  rows: 32,
  isTTY: true,
});
let logged = "";
stdout.on("data", (chunk) => {
  logged += chunk.toString();
});
const stdin = Object.assign(new PassThrough(), {
  isTTY: true,
  setRawMode() {},
  ref() {},
  unref() {},
});
const app = await render(
  <AppStoreContext.Provider value={store}>
    <DiffPanel
      messages={[]}
      onClose={() => {}}
      onAttach={(input) => {
        attached = input;
      }}
    />
  </AppStoreContext.Provider>,
  { stdout, stdin, exitOnCtrlC: false, patchConsole: false }
);
app.waitUntilExit().catch((error) => console.log("render exit", error));
try {
  instances.get(stdout)!.setAltScreenActive(true, true);
  instances.get(stdout)!.onRender();
  await Bun.sleep(150);
  if (!instances.get(stdout))
    console.log("unmounted", Bun.stripANSI(logged).slice(-2000));
  const ink = instances.get(stdout)!;
  const frame = () => {
    const screen = ink.frontFrame.screen;
    const rendered = Array.from({ length: screen.height }, (_, y) =>
      Array.from({ length: screen.width }, (_, x) => cellAt(screen, x, y).char)
        .join("")
        .trimEnd()
    ).join("\n");
    return rendered;
  };
  const rendered = frame();
  const click = async (label: string) => {
    const rows = frame().split("\n");
    const y = rows.findIndex((row) => row.includes(label));
    assert.ok(y >= 0, label);
    assert.ok(ink.dispatchClick(rows[y]!.indexOf(label) + 1, y), label);
    await Bun.sleep(80);
    ink.onRender();
  };
  assert.match(rendered, /Current changes/);
  assert.match(rendered, /guide\.md/);
  assert.match(rendered, /Panel content/);
  assert.match(rendered, /Ask about guide\.md/);
  await click("Next");
  await click("file7.md");
  await click("Ask about file7.md");
  assert.match(attached, /diff for file7.md/);
  console.log(
    "PASS: fullscreen panel renders content and clicks Next, file 7 and Ask"
  );
  ink.setAltScreenActive(false);
} finally {
  app.unmount();
  app.cleanup();
  stdin.destroy();
  stdout.destroy();
}
