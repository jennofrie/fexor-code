import { createHash } from "crypto";
import { isDeepStrictEqual } from "util";
import { ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod/v4";
import type { Command } from "../types/command.js";

import { registerSkillFiles } from "./mcpSkillFiles.js";
import { errorMessage } from "../utils/errors.js";
import { parseFrontmatter } from "../utils/frontmatterParser.js";
import { logMCPError } from "../utils/log.js";
import { LRUCache } from "lru-cache";
import { recursivelySanitizeUnicode } from "../utils/sanitization.js";
import {
  ensureConnectedClient,
  fetchResourcesForClient,
} from "../services/mcp/client.js";
import { normalizeNameForMCP } from "../services/mcp/normalization.js";
import type {
  MCPServerConnection,
  ServerResource,
} from "../services/mcp/types.js";
import { getMCPSkillBuilders } from "./mcpSkillBuilders.js";

type McpPromptCommand = Extract<Command, { type: "prompt" }>;

const MCP_SKILL_CACHE_SIZE = 20;
const SKILL_URI_SCHEME = "skill://";
const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

const SkillResourceManifestEntrySchema = z.object({
  uri: z.string().min(1),
  digest: z.string(),
  size: z.number().int().nonnegative(),
});
const SkillEntrySchema = z.object({
  uri: z.string().min(1),
  frontmatter: z.looseObject({
    name: z.string().trim().min(1),
    description: z.string().trim().min(1),
  }),
  resources: z.union([
    z.array(SkillResourceManifestEntrySchema),
    z.literal("dynamic"),
  ]),
});
const SkillsListResultSchema = z.object({
  resultType: z.literal("complete"),
  skills: z.array(SkillEntrySchema),
  ttlMs: z.number().int().nonnegative(),
  cacheScope: z.string(),
  nextCursor: z.string().optional(),
});
const SkillGetResultSchema = z.object({
  resultType: z.literal("complete"),
  skill: SkillEntrySchema,
  ttlMs: z.number().int().nonnegative(),
  cacheScope: z.string(),
});

type SkillEntry = z.infer<typeof SkillEntrySchema>;

type ExtensionCapabilities = {
  extensions?: Record<string, { directoryRead?: boolean }>;
};

function supportsModernSkills(client: MCPServerConnection): boolean {
  if (client.type !== "connected" || !client.capabilities?.resources)
    return false;
  const capabilities = client.capabilities as typeof client.capabilities &
    ExtensionCapabilities;
  const extension = capabilities.extensions?.[SKILLS_EXTENSION];
  return (
    !!extension && typeof extension === "object" && !Array.isArray(extension)
  );
}

function isSkillResource(resource: ServerResource): boolean {
  return resource.uri.startsWith(SKILL_URI_SCHEME);
}

function getSkillName(serverName: string, resource: ServerResource): string {
  const rawName =
    resource.name && resource.name.length > 0
      ? resource.name
      : resource.uri.slice(SKILL_URI_SCHEME.length);
  return "mcp__" + normalizeNameForMCP(serverName) + "__" + rawName;
}

function getModernSkillName(serverName: string, entry: SkillEntry): string {
  // Stable even when servers normalize to the same prefix or pages reorder.
  const suffix = createHash("sha256")
    .update(JSON.stringify([serverName, entry.uri]))
    .digest("hex")
    .slice(0, 16);
  return (
    "mcp__" +
    normalizeNameForMCP(serverName) +
    "__" +
    entry.frontmatter.name +
    "-" +
    suffix
  );
}

function promptCommand(command: Command): McpPromptCommand {
  if (
    command.type !== "prompt" ||
    typeof command.getPromptForCommand !== "function"
  )
    throw new Error("Invalid MCP skill command");
  return command;
}

async function readSkillContent(
  client: MCPServerConnection,
  uri: string
): Promise<string | null> {
  if (client.type !== "connected") return null;
  const connectedClient = await ensureConnectedClient(client);
  const result = (await connectedClient.client.request(
    { method: "resources/read", params: { uri } },
    ReadResourceResultSchema
  )) as ReadResourceResult;

  for (const content of result.contents) {
    if (
      content.uri === uri &&
      "text" in content &&
      typeof content.text === "string"
    ) {
      return content.text;
    }
  }
  return null;
}

function verifySkillContent(entry: SkillEntry, rawContent: string): void {
  if (entry.resources !== "dynamic") {
    const manifest = entry.resources.find(
      (resource) => resource.uri === entry.uri
    );
    if (!manifest) throw new Error("SKILL.md is missing from the manifest");
    const bytes = Buffer.from(rawContent, "utf8");
    const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== manifest.size || digest !== manifest.digest) {
      throw new Error("SKILL.md digest or size does not match the manifest");
    }
  }
}

function buildSkillCommand(
  entry: SkillEntry,
  skillName: string,
  rawContent: string
): McpPromptCommand {
  const { createSkillCommand, parseSkillFrontmatterFields } =
    getMCPSkillBuilders();
  const sanitized = recursivelySanitizeUnicode(rawContent);
  const { frontmatter, content: markdownContent } = parseFrontmatter(
    sanitized,
    entry.uri
  );
  if (!isDeepStrictEqual({ ...frontmatter }, entry.frontmatter)) {
    throw new Error("SKILL.md frontmatter does not match skills/list metadata");
  }
  const parsed = parseSkillFrontmatterFields(
    frontmatter,
    markdownContent,
    skillName
  );
  return promptCommand(
    createSkillCommand({
      ...parsed,
      skillName,
      markdownContent,
      source: "mcp",
      baseDir: undefined,
      loadedFrom: "mcp",
      paths: undefined,
    })
  );
}

async function getModernSkill(
  client: MCPServerConnection,
  uri: string
): Promise<SkillEntry> {
  if (client.type !== "connected")
    throw new Error("MCP server is disconnected");
  const connectedClient = await ensureConnectedClient(client);
  const result = await connectedClient.client.request(
    { method: "skills/get", params: { uri } },
    SkillGetResultSchema
  );
  if (result.skill.uri !== uri)
    throw new Error("skills/get returned a different URI");
  return result.skill;
}

function createModernSkillCommand(
  client: MCPServerConnection,
  entry: SkillEntry,
  skillName: string
): McpPromptCommand {
  const placeholder = buildSkillCommandFromMetadata(entry, skillName);
  return {
    ...placeholder,
    contentLength:
      entry.resources === "dynamic"
        ? 0
        : (entry.resources.find((resource) => resource.uri === entry.uri)
            ?.size ?? 0),
    async getPromptForCommand(args, toolUseContext) {
      const load = async (candidate: SkillEntry): Promise<McpPromptCommand> => {
        const rawContent = await readSkillContent(client, candidate.uri);
        if (rawContent === null)
          throw new Error("SKILL.md has no text content");
        verifySkillContent(candidate, rawContent);
        return buildSkillCommand(candidate, skillName, rawContent);
      };

      let command: McpPromptCommand;
      try {
        command = await load(entry);
      } catch (error) {
        const refreshed = await getModernSkill(client, entry.uri);
        if (isDeepStrictEqual(refreshed, entry)) throw error;
        command = await load(refreshed);
        entry = refreshed;
      }
      if (client.type !== "connected")
        throw new Error("MCP server is disconnected");
      registerSkillFiles(client.client, entry.uri, entry.resources);
      return command.getPromptForCommand(args, toolUseContext);
    },
  };
}

function buildSkillCommandFromMetadata(
  entry: SkillEntry,
  skillName: string
): McpPromptCommand {
  const { createSkillCommand, parseSkillFrontmatterFields } =
    getMCPSkillBuilders();
  const frontmatter = entry.frontmatter as Parameters<
    typeof parseSkillFrontmatterFields
  >[0];
  const parsed = parseSkillFrontmatterFields(frontmatter, "", skillName);
  return promptCommand(
    createSkillCommand({
      ...parsed,
      skillName,
      description: String(entry.frontmatter.description),
      hasUserSpecifiedDescription: true,
      markdownContent: "",
      source: "mcp",
      baseDir: undefined,
      loadedFrom: "mcp",
      paths: undefined,
    })
  );
}

/** Look up an explicitly selected URI, including entries omitted from skills/list. */
export async function getMcpSkillByUri(
  client: MCPServerConnection,
  uri: string
): Promise<Command> {
  if (!supportsModernSkills(client))
    throw new Error("Server does not support MCP skills");
  const entry = await getModernSkill(client, uri);
  return createModernSkillCommand(
    client,
    entry,
    getModernSkillName(client.name, entry)
  );
}

async function fetchModernSkills(
  client: MCPServerConnection,
  record: Discovery
): Promise<Command[]> {
  if (client.type !== "connected") return [];
  const connectedClient = await ensureConnectedClient(client);
  const entries: SkillEntry[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  const identities = new Set<string>();

  do {
    const result = await connectedClient.client.request(
      {
        method: "skills/list",
        params: cursor === undefined ? {} : { cursor },
      },
      SkillsListResultSchema
    );
    for (const entry of result.skills) {
      if (identities.has(entry.uri)) throw new Error("Duplicate skill URI");
      identities.add(entry.uri);
      entries.push(entry);
    }
    record.expires = Math.min(record.expires, Date.now() + result.ttlMs);
    if (result.nextCursor !== undefined) {
      if (cursors.has(result.nextCursor)) {
        throw new Error("skills/list returned a repeated pagination cursor");
      }
      cursors.add(result.nextCursor);
    }
    cursor = result.nextCursor;
  } while (cursor !== undefined);

  return entries.map((entry) =>
    createModernSkillCommand(
      client,
      entry,
      getModernSkillName(client.name, entry)
    )
  );
}

async function fetchLegacySkills(
  client: MCPServerConnection
): Promise<Command[]> {
  if (client.type !== "connected" || !client.capabilities?.resources) return [];
  const resources = await fetchResourcesForClient(client);
  const skillResources = resources.filter(isSkillResource);
  if (skillResources.length === 0) return [];

  const { createSkillCommand, parseSkillFrontmatterFields } =
    getMCPSkillBuilders();
  const skills = await Promise.all(
    skillResources.map(async (resource): Promise<Command | null> => {
      try {
        const rawContent = await readSkillContent(client, resource.uri);
        if (rawContent === null) return null;
        const sanitized = recursivelySanitizeUnicode(rawContent);
        const { frontmatter, content: markdownContent } = parseFrontmatter(
          sanitized,
          resource.uri
        );
        const skillName = getSkillName(client.name, resource);
        const parsed = parseSkillFrontmatterFields(
          frontmatter,
          markdownContent,
          skillName
        );
        const description =
          parsed.hasUserSpecifiedDescription || !resource.description
            ? parsed.description
            : resource.description;
        return createSkillCommand({
          ...parsed,
          description,
          skillName,
          markdownContent,
          source: "mcp",
          baseDir: undefined,
          loadedFrom: "mcp",
          paths: undefined,
        });
      } catch (error) {
        logMCPError(
          client.name,
          `Failed to load skill '${resource.uri}': ${errorMessage(error)}`
        );
        return null;
      }
    })
  );
  return skills.filter((skill): skill is Command => skill !== null);
}

type Discovery = {
  connection: object;
  expires: number;
  pending: Promise<Command[]>;
};

// Never share a listing across connections, even for public catalogs. Compare
// expiration at lookup time so an old connection cannot evict its replacement.
const cache = new LRUCache<string, Discovery>({ max: MCP_SKILL_CACHE_SIZE });
export const fetchMcpSkillsForClient = Object.assign(
  (client: MCPServerConnection): Promise<Command[]> => {
    if (client.type !== "connected") return Promise.resolve([]);
    const current = cache.get(client.name);
    if (current?.connection === client.client && current.expires > Date.now())
      return current.pending;
    const record: Discovery = {
      connection: client.client,
      expires: Infinity,
      pending: Promise.resolve()
        .then(() =>
          supportsModernSkills(client)
            ? fetchModernSkills(client, record)
            : fetchLegacySkills(client)
        )
        .catch((error) => {
          if (cache.peek(client.name) === record) cache.delete(client.name);
          logMCPError(
            client.name,
            "Failed to fetch skills: " + errorMessage(error)
          );
          return [];
        }),
    };
    cache.set(client.name, record);
    return record.pending;
  },
  { cache }
);
