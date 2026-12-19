import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
const d = await mkdtemp(join(tmpdir(), "dirs-"));
for (const dir of ["child", "extra", "sibling", ".claude"])
  await mkdir(join(d, dir));
const put = (f, content = "instructions") => writeFile(join(d, f), content);
const st = await import("../src/bootstrap/state.js");
st.setOriginalCwd(d);
const {
  getMemoryFiles,
  clearMemoryFileCaches,
  getMemoryFilesForNestedDirectory: nested,
} = await import("../src/utils/claudemd.js");
const paths = (arr) =>
  arr
    .map((f) => f.path)
    .filter((p) => p.startsWith(d))
    .map((p) => relative(d, p));
for (const dir of ["child", "extra", "sibling", "."])
  await put(dir + "/AGENTS.md");
await put(".claude/CLAUDE.md");
process.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD = "1";
st.setAdditionalDirectoriesForClaudeMd([d + "/extra"]);
console.log("initial", JSON.stringify(paths(await getMemoryFiles())));
st.setOriginalCwd(d + "/child");
assert.ok(paths(await getMemoryFiles()).includes("child/AGENTS.md"));
clearMemoryFileCaches();
console.log("with clear", JSON.stringify(paths(await getMemoryFiles())));
await put("child/CLAUDE.md", "child rule");
await put("extra/CLAUDE.md");
await put("CLAUDE.md", "parent rule\n@child/CLAUDE.md\n");
clearMemoryFileCaches();
const root = await realpath(d);
// Compare the full results by identity, without filtering out realpath aliases.
const included = (await Promise.all((await getMemoryFiles(true)).map(
  async file => relative(root, await realpath(file.path))
))).filter(path => !path.startsWith(".."));
assert.deepEqual(included, [
  "CLAUDE.md",
  "child/CLAUDE.md",
  ".claude/CLAUDE.md",
  "extra/CLAUDE.md",
]);
const set = new Set();
for (const [dir, expected] of [
  ["child", ["child/CLAUDE.md"]],
  ["child", []],
  ["sibling", ["sibling/AGENTS.md"]],
])
  assert.deepEqual(
    paths(await nested(d + "/" + dir, d + "/" + dir + "/t.ts", set)),
    expected
  );
console.log(
  "PASS: directory change, additional roots, include precedence and repeated visits"
);
