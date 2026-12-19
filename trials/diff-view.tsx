// Run separately so Bun's module stubs cannot affect other tests.
import { mock } from "bun:test";
import { PassThrough } from "node:stream";
import { strict as assert } from "node:assert";
import React from "react";
const gitFile = {
  path: "guide.md",
  linesAdded: 60,
  linesRemoved: 0,
  isBinary: false,
  isLargeFile: false,
  isTruncated: false,
};
const hunk = {
  oldStart: 1,
  oldLines: 0,
  newStart: 1,
  newLines: 60,
  lines: Array.from(
    { length: 60 },
    (_, i) => "+Example row " + String(i + 1).padStart(2, "0")
  ),
};
const git = {
  files: [gitFile],
  stats: { filesCount: 1, linesAdded: 60, linesRemoved: 0 },
  loading: false,
  hunks: new Map([["guide.md", [hunk]]]),
};
const turns = [
  {
    turnIndex: 7,
    userPromptPreview: "Update the guide",
    stats: { filesChanged: 1, linesAdded: 60, linesRemoved: 0 },
    files: new Map([
      ["readme.md", { ...gitFile, filePath: "readme.md", hunks: [hunk] }],
    ]),
  },
];
let closed = 0;
let attached = "";
let refresh;
mock.module("../src/hooks/useDiffData.js", () => ({
  useDiffData: () => {
    const [data, set] = React.useState(git);
    refresh = set;
    return data;
  },
}));
mock.module("../src/hooks/useTurnDiffs.js", () => ({
  useTurnDiffs: () => turns,
}));
const { KeybindingProvider } =
  await import("../src/keybindings/KeybindingContext.js");
const { parseBindings } = await import("../src/keybindings/parser.js");
mock.module("../src/context/overlayContext.js", () => ({
  useRegisterOverlay: () => {},
}));
const { DiffDialog } = await import("../src/components/diff/DiffDialog.js");
const { render } = await import("../src/ink.js");
const { default: instances } = await import("../src/ink/instances.js");
const { cellAt } = await import("../src/ink/screen.js");
const { DEFAULT_BINDINGS } =
  await import("../src/keybindings/defaultBindings.js");
const { KeybindingBlockSchema } = await import("../src/keybindings/schema.js");
const block = DEFAULT_BINDINGS.find((b) => b.context === "DiffDialog");
KeybindingBlockSchema().parse(block);
const stdout = Object.assign(new PassThrough(), {
  columns: Number(process.env.TEST_WIDTH ?? 88),
  rows: 24,
  isTTY: true,
});
let logged = "";
stdout.on("data", (b) => (logged += b.toString()));
const stdin = Object.assign(new PassThrough(), {
  isTTY: true,
  setRawMode() {},
  ref() {},
  unref() {},
});
const { AppStoreContext } = await import("../src/state/AppState.js");
const settings = {};
const store = { getState: () => ({ settings }), subscribe: () => () => {} };
const contexts = new Set();
const chord = { current: null };
const node = (
  <AppStoreContext.Provider value={store}>
    <KeybindingProvider
      bindings={parseBindings(DEFAULT_BINDINGS)}
      pendingChordRef={chord}
      pendingChord={null}
      setPendingChord={(value) => {
        chord.current = value;
      }}
      activeContexts={contexts}
      registerActiveContext={(name) => contexts.add(name)}
      unregisterActiveContext={(name) => contexts.delete(name)}
      handlerRegistryRef={{ current: new Map() }}
    >
      <DiffDialog
        messages={[]}
        onDone={(_result, options) => {
          closed++;
          if (options?.nextInput) attached = options.nextInput;
        }}
      />
    </KeybindingProvider>
  </AppStoreContext.Provider>
);
const app = await render(node, {
  stdout,
  stdin,
  exitOnCtrlC: false,
  patchConsole: false,
});
app.waitUntilExit().catch((err) => console.log("exit", err));
function snapshot() {
  if (!instances.get(stdout))
    console.log("unmounted", Bun.stripANSI(logged).slice(-1400));
  const s = instances.get(stdout).frontFrame.screen;
  return Array.from({ length: s.height }, (_, y) =>
    Array.from({ length: s.width }, (_, x) => cellAt(s, x, y).char)
      .join("")
      .trimEnd()
  ).join("\n");
}
async function key(name) {
  const keys = {
    tab: "\t",
    escape: "\x1b",
    enter: "\r",
    up: "\x1b[A",
    down: "\x1b[B",
    left: "\x1b[D",
    right: "\x1b[C",
    pagedown: "\x1b[6~",
    pageup: "\x1b[5~",
  };
  assert.ok(keys[name]);
  stdin.write(keys[name]);
  await Bun.sleep(name === "escape" ? 180 : 100);
  return snapshot();
}
try {
  await Bun.sleep(140);
  assert.match(snapshot(), /guide\.md/);
  assert.match(snapshot(), /\+60/);
  assert.match(await key("tab"), /choose/);
  await key("down");
  assert.match(await key("escape"), /guide\.md/);
  await key("tab");
  await key("down");
  assert.match(await key("enter"), /readme\.md/);
  assert.match(await key("left"), /guide\.md/);
  const start = await key("enter");
  assert.match(start, /Example row 01/);
  assert.doesNotMatch(start, /Example row 60/);
  const down = await key("down");
  assert.notEqual(down, start);
  assert.equal(await key("up"), start);
  const page = await key("pagedown");
  assert.doesNotMatch(page, /Example row 01/);
  assert.match(page, /Example row /);
  assert.equal(await key("pageup"), start);
  for (let n = 0; n < 6; n++) await key("pagedown");
  assert.match(snapshot(), /Example row 60/);
  assert.match(await key("escape"), /select/);
  assert.equal(closed, 0);
  assert.match(await key("right"), /readme\.md/);
  assert.match(await key("left"), /guide\.md/);
  assert.match(await key("enter"), /Example row 01/);
  assert.match(await key("tab"), /Enter attach/);
  // A refresh inserting a file before the focused row must not change Ask.
  refresh({ ...git, files: [{ ...gitFile, path: "aaa.md" }, ...git.files] });
  await Bun.sleep(150);
  await key("enter");
  assert.equal(closed, 1);
  assert.match(attached, /diff file="guide\.md"/);
  assert.match(attached, /\+Example row 60/);
  console.log(
    "PASS: diff bindings, source selection, cancellation, line/page scroll, last line, source switching and attach-to-prompt across refresh"
  );
} finally {
  app.unmount();
  app.cleanup();
  stdin.destroy();
  stdout.destroy();
}
