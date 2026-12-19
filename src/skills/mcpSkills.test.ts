import { createHash } from "crypto";
import { beforeEach, describe, expect, test } from "bun:test";
import "./loadSkillsDir.js";
import type { MCPServerConnection } from "../services/mcp/types.js";
import { verifySkillFile } from "./mcpSkillFiles.js";
import { fetchMcpSkillsForClient, getMcpSkillByUri } from "./mcpSkills.js";

type Entry = {
  uri: string;
  frontmatter: { name: string; description: string };
  resources: "dynamic" | Array<{ uri: string; digest: string; size: number }>;
};

function entry(uri: string, name = "review"): Entry {
  return {
    uri,
    frontmatter: { name, description: "Review code carefully" },
    resources: "dynamic",
  };
}

function clientWith(
  entries: Entry[],
  readContent?: string,
  modern = true
): {
  client: MCPServerConnection;
  requests: Array<{ method: string; params?: unknown }>;
} {
  const requests: Array<{ method: string; params?: unknown }> = [];
  const client = {
    name: "modern",
    type: "connected",
    config: { type: "sdk", name: "modern", scope: "local" },
    capabilities: {
      resources: {},
      ...(modern
        ? { extensions: { "io.modelcontextprotocol/skills": {} } }
        : {}),
    },
    client: {
      request: async (request: {
        method: string;
        params?: { cursor?: string; uri?: string };
      }) => {
        requests.push(request);
        if (request.method === "skills/list") {
          const second = request.params?.cursor === "next";
          return {
            resultType: "complete",
            skills: second ? entries.slice(1) : entries.slice(0, 1),
            ttlMs: 60_000,
            cacheScope: "private",
            ...(second ? {} : { nextCursor: "next" }),
          };
        }
        if (request.method === "resources/list") {
          return {
            resources: [{ uri: "skill://legacy/SKILL.md", name: "legacy" }],
          };
        }
        if (request.method === "resources/read") {
          return {
            contents: [{ uri: request.params?.uri, text: readContent ?? "" }],
          };
        }
        if (request.method === "skills/get") {
          return {
            resultType: "complete",
            skill: entries.find((item) => item.uri === request.params?.uri),
            ttlMs: 60_000,
            cacheScope: "private",
          };
        }
        throw new Error(`unexpected ${request.method}`);
      },
    },
  } as unknown as MCPServerConnection;
  return { client, requests };
}

beforeEach(() => {
  fetchMcpSkillsForClient.cache.clear();
});

describe("modern MCP skills", () => {
  test("paginates 100 skills without reading bodies and preserves URI identity", async () => {
    const { client, requests } = clientWith(
      Array.from({ length: 100 }, (_, index) =>
        entry(`skill://${index}/SKILL.md`)
      )
    );
    const skills = await fetchMcpSkillsForClient(client);
    expect(skills).toHaveLength(100);
    expect(new Set(skills.map((skill) => skill.name)).size).toBe(100);
    expect(requests.map((request) => request.method)).toEqual([
      "skills/list",
      "skills/list",
    ]);
  });

  test("reads and verifies SKILL.md only when invoked", async () => {
    const raw =
      "---\nname: review\ndescription: Review code carefully\n---\n\nCheck the diff.\n";
    const item = entry("skill://review/SKILL.md");
    const bytes = Buffer.from(raw);
    item.resources = [
      {
        uri: item.uri,
        digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
        size: bytes.byteLength,
      },
    ];
    const { client, requests } = clientWith([item], raw);
    const [skill] = await fetchMcpSkillsForClient(client);
    expect(
      requests.some((request) => request.method === "resources/read")
    ).toBe(false);

    expect(skill?.type).toBe("prompt");
    if (skill?.type !== "prompt") return;
    const prompt = await skill.getPromptForCommand("", {} as never);
    expect(prompt[0]).toEqual({ type: "text", text: "Check the diff.\n" });
    expect(
      requests.filter((request) => request.method === "resources/read")
    ).toHaveLength(1);
  });

  test("an explicit URI verifies supporting files on the active connection", async () => {
    const raw =
      "---\nname: review\ndescription: Review code carefully\n---\n\nCheck.\n";
    const item = entry("skill://review/SKILL.md");
    const uri = "skill://review/notes.md";
    const file = (uri: string, text: string) => ({
      uri,
      size: Buffer.byteLength(text),
      digest: "sha256:" + createHash("sha256").update(text).digest("hex"),
    });
    item.resources = [file(item.uri, raw), file(uri, "é")];
    const { client, requests } = clientWith([item], raw);
    if (client.type !== "connected")
      throw new Error("fixture must be connected");
    const skill = await getMcpSkillByUri(client, item.uri);
    expect(requests.map((r) => r.method)).toEqual(["skills/get"]);
    if (skill.type !== "prompt") throw new Error("missing prompt");
    await skill.getPromptForCommand("", {} as never);
    const check = (text: string) =>
      verifySkillFile(client.client, uri, [{ uri, text }]);
    expect(() => check("é")).not.toThrow();
    expect(() => check("ab")).toThrow("digest");
    expect(() => check("abc")).toThrow("size");
    expect(() => verifySkillFile({}, uri, [{ uri, text: "ab" }])).not.toThrow();
    expect(() =>
      verifySkillFile(client.client, uri, [{ uri, blob: "w6k=" }])
    ).not.toThrow();
  });

  test("retains eager legacy resource compatibility", async () => {
    const raw =
      "---\nname: legacy\ndescription: Legacy workflow\n---\n\nUse the checklist.\n";
    const { client, requests } = clientWith([], raw, false);
    const skills = await fetchMcpSkillsForClient(client);
    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe("mcp__modern__legacy");
    expect(requests.map((request) => request.method)).toEqual([
      "resources/list",
      "resources/read",
    ]);
  });

  test("rejects content that fails manifest verification", async () => {
    const raw =
      "---\nname: review\ndescription: Review code carefully\n---\n\nChanged.\n";
    const item = entry("skill://review/SKILL.md");
    item.resources = [
      { uri: item.uri, digest: "sha256:" + "0".repeat(64), size: 1 },
    ];
    const { client } = clientWith([item], raw);
    const [skill] = await fetchMcpSkillsForClient(client);
    expect(skill?.type).toBe("prompt");
    if (skill?.type !== "prompt") return;
    await expect(skill.getPromptForCommand("", {} as never)).rejects.toThrow(
      "digest or size"
    );
  });
});
