import assert from "node:assert/strict";
import "../src/skills/loadSkillsDir.js";
import { fetchMcpSkillsForClient as fetchSkills } from "../src/skills/mcpSkills.js";
import { createHash } from "node:crypto";
const raw = "---\nname: review\ndescription: Review code\n---\n\nfixture\n";
function entry(id, body = raw) {
  const uri = "skill://" + id + "/SKILL.md";
  return {
    uri,
    frontmatter: { name: "review", description: "Review code" },
    resources: [
      {
        uri,
        digest: "sha256:" + createHash("sha256").update(body).digest("hex"),
        size: Buffer.byteLength(body),
      },
    ],
  };
}
const a = entry("a"),
  b = entry("b");
function make(name, fn, ext = true, res = true) {
  const calls = [];
  const client = {
    name,
    type: "connected",
    config: { type: "sdk", name, scope: "local" },
    capabilities: {
      ...(ext ? { extensions: { "io.modelcontextprotocol/skills": {} } } : {}),
      ...(res ? { resources: {} } : {}),
    },
    client: {
      request: async (req, schema) => {
        calls.push(req.method);
        const obj = fn(req.method, req.params, calls.length);
        return schema.parse(obj);
      },
    },
  };
  return { client, calls, get: () => fetchSkills(client) };
}
const list = (skills = [a], ttlMs = 60000) => ({
  resultType: "complete",
  ttlMs,
  cacheScope: "private",
  skills,
});
const read = (uri = a.uri, text = raw) => ({ contents: [{ uri, text }] });
const get = (skill) => ({
  resultType: "complete",
  ttlMs: 3000,
  cacheScope: "private",
  skill,
});
for (const cursor of ["x", ""]) {
  const x = make("page" + cursor, (_, p, i) => {
    if (i > 4) throw Error("cutoff");
    return { ...list(), nextCursor: cursor };
  });
  await x.get();
  assert.equal(x.calls.length, 2);
  console.log("cursor", JSON.stringify(cursor), "requests", x.calls.length);
}
const fail = make("bad", (_, p, i) =>
  i === 1 ? { resultType: "complete", skills: [a] } : list()
);
console.log(
  "bad then good",
  (await fail.get()).length,
  (await fail.get()).length,
  fail.calls.length
);
assert.equal(fail.calls.length, 2);
assert.equal((await fail.get()).length, 1);
fetchSkills.cache.delete("bad");
console.log("after eviction", (await fail.get()).length);
const t = make("ttl", (_, p, i) => list([a], i === 1 ? 55 : 30000));
await t.get();
fetchSkills.cache.delete("ttl");
await t.get();
await Bun.sleep(90);
await t.get();
assert.equal(t.calls.length, 2);
console.log("ttl list calls", t.calls.length);
const t1 = make("foo.bar", () => list([a])),
  t2 = make("foo_bar", () => list([b]));
assert.notEqual((await t1.get())[0].name, (await t2.get())[0].name);
console.log("cross-server", (await t1.get())[0].name, (await t2.get())[0].name);
for (const [name, initial, refresh, body] of [
  ["changed", entry("a", "old"), a, raw],
  ["changedURI", entry("a", "old"), b, raw],
  [
    "dynamic",
    { ...a, resources: "dynamic" },
    { ...a, resources: "dynamic" },
    raw,
  ],
  [
    "frontmatter",
    { ...a, frontmatter: { ...a.frontmatter, description: "wrong" } },
    { ...a, frontmatter: { ...a.frontmatter, description: "wrong" } },
    raw,
  ],
  [
    "digestOnly",
    {
      ...a,
      resources: [{ ...a.resources[0], digest: "sha256:" + "0".repeat(64) }],
    },
    a,
    raw,
  ],
  ["sizeOnly", { ...a, resources: [{ ...a.resources[0], size: 9 }] }, a, raw],
]) {
  const x = make(name, (m, p) =>
    m === "skills/list"
      ? list([initial])
      : m === "skills/get"
        ? get(refresh)
        : read(p.uri, body)
  );
  const [cmd] = await x.get();
  let values = [];
  for (let i = 0; i < 2; i++)
    try {
      values.push((await cmd.getPromptForCommand("", {}))[0].text.trim());
    } catch (e) {
      values.push(e.message);
    }
  if (name === "changedURI")
    assert.ok(values.every((v) => v.includes("different URI")));
  else if (name === "frontmatter")
    assert.ok(values.every((v) => v.includes("frontmatter")));
  else assert.deepEqual(values, ["fixture", "fixture"]);
  if (name === "changed")
    assert.equal(x.calls.filter((v) => v === "skills/get").length, 1);
  console.log(name, JSON.stringify(values), x.calls.join(","));
}
const n = make("noresources", () => list(), true, false);
console.log("without resources", (await n.get()).length, n.calls.length);
const m = make("empty", () =>
  list([{ uri: a.uri, frontmatter: {}, resources: "dynamic" }])
);
console.log("empty frontmatter", (await m.get())[0]?.name);
const stale = make("reconnect", () => list([a]));
const fresh = make("reconnect", () => list([b]));
await stale.get();
await fresh.get();
assert.equal(fresh.calls.length, 1);
console.log("simulated reconnect", stale.calls.length, fresh.calls.length);
const two = make("partial", (_, p, i) =>
  i === 1
    ? { ...list(), nextCursor: "next" }
    : { ...list(), skills: [{ uri: "x" }] }
);
console.log("invalid second page", (await two.get()).length, two.calls.length);

assert.equal((await n.get()).length, 0);
assert.equal(n.calls.length, 0);
assert.equal((await m.get()).length, 0);
assert.equal((await two.get()).length, 0);
