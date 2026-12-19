import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.NODE_ENV = "test";

const fixture = await mkdtemp(join(tmpdir(), "fexor-agents-"));
let current = fixture;

const { setOriginalCwd } = await import("../src/bootstrap/state.js");
setOriginalCwd(current);

const { getMemoryFiles } = await import("../src/utils/claudemd.js");

async function loadPaths() {
  getMemoryFiles.cache.clear();
  return (await getMemoryFiles())
    .map((file) => file.path)
    .filter((path) => path.startsWith(fixture));
}

try {
  const child = join(fixture, "packages", "app");
  const sibling = join(fixture, "packages", "other");
  await mkdir(child, { recursive: true });
  await mkdir(sibling, { recursive: true });
  await writeFile(join(fixture, "AGENTS.md"), "root agents");
  await writeFile(join(child, "AGENTS.md"), "child agents");
  await writeFile(join(sibling, "AGENTS.md"), "sibling agents");

  let paths = await loadPaths();
  assert(paths.includes(join(fixture, "AGENTS.md")));
  assert(!paths.includes(join(child, "AGENTS.md")));
  assert(!paths.includes(join(sibling, "AGENTS.md")));

  await writeFile(join(fixture, "CLAUDE.md"), "root claude");
  current = child;
  setOriginalCwd(current);
  paths = await loadPaths();
  assert(paths.includes(join(fixture, "CLAUDE.md")));
  assert(!paths.includes(join(fixture, "AGENTS.md")));
  assert(paths.includes(join(child, "AGENTS.md")));
  assert(!paths.includes(join(sibling, "AGENTS.md")));

  console.log(
    "PASS: AGENTS.md fallback, Claude precedence, nested override and sibling isolation"
  );
} finally {
  await rm(fixture, { recursive: true, force: true });
}
