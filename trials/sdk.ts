import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod/v4";
import "../src/skills/loadSkillsDir.js";
import { fetchMcpSkillsForClient } from "../src/skills/mcpSkills.js";
import { ReadMcpResourceTool } from "../src/tools/ReadMcpResourceTool/ReadMcpResourceTool.js";

const extensions = { "io.modelcontextprotocol/skills": {} };
const name = "offline-sdk";
const raw = "---\nname: review\ndescription: Review code\n---\n\nfixture\n";
const uri = "skill://fixture/SKILL.md";
const support = "skill://fixture/check.txt";
function manifest(uri: string, text: string) {
  return {
    uri,
    size: Buffer.byteLength(text),
    digest: "sha256:" + createHash("sha256").update(text).digest("hex"),
  };
}
const metadata = {
  uri,
  frontmatter: { name: "review", description: "Review code" },
  resources: [manifest(uri, raw), manifest(support, "ok")],
};
for (let attempt = 0; attempt < 2; attempt++) {
  const [left, right] = InMemoryTransport.createLinkedPair();
  const server = new Server(
    { name, version: "1" },
    { capabilities: { resources: { listChanged: true }, extensions } }
  );
  const client = new Client(
    { name: "fixture", version: "1" },
    { capabilities: { extensions } }
  );
  let listed = 0,
    read = 0,
    supportText = "ok";
  server.setRequestHandler(
    z.object({
      method: z.literal("skills/list"),
      params: z.object({}).optional(),
    }),
    async () => {
      listed++;
      return {
        resultType: "complete",
        skills: [metadata],
        ttlMs: 60000,
        cacheScope: "private",
      };
    }
  );
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    read++;
    return {
      contents: [
        { uri: params.uri, text: params.uri === uri ? raw : supportText },
      ],
    };
  });
  try {
    await server.connect(right);
    await client.connect(left);
    const connection = {
      type: "connected",
      name,
      config: { name, type: "sdk", scope: "local" },
      client,
      capabilities: client.getServerCapabilities(),
    };
    const [cmd] = await fetchMcpSkillsForClient(connection);
    assert.equal(listed, 1);
    assert.equal(read, 0);
    assert.equal(cmd?.type, "prompt");
    await cmd.getPromptForCommand("", {});
    assert.equal(read, 1);
    const load = () =>
      ReadMcpResourceTool.call(
        { server: name, uri: support },
        { options: { mcpClients: [connection] } }
      );
    assert.equal((await load()).data.contents[0].text, "ok");
    supportText = "no";
    await assert.rejects(load, /digest/);
    await fetchMcpSkillsForClient(connection);
    assert.equal(listed, 1);
    fetchMcpSkillsForClient.cache.delete(name);
    await fetchMcpSkillsForClient(connection);
    assert.equal(listed, 2);
  } finally {
    await client.close();
    await server.close();
  }
}
console.log(
  "PASS: in-memory MCP SDK, reconnect, invalidation, lazy body and supporting resource verification"
);
