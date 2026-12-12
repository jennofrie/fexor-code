/**
 * Template job commands — `claude new|list|reply`. A minimal template store
 * persisting one JSON file per template under `<config>/templates/`.
 * Dynamically imported by the CLI entrypoint only when one of those
 * subcommands is dispatched (TEMPLATES).
 */

import { mkdir, readdir, readFile, writeFile } from "fs/promises";
import { join } from "path";
import { getClaudeConfigHomeDir } from "../../utils/envUtils.js";
import { isFsInaccessible } from "../../utils/errors.js";
import { jsonParse } from "../../utils/slowOperations.js";

type Template = {
  name: string;
  body: string;
  createdAt: number;
};

function getTemplatesDir(): string {
  return join(getClaudeConfigHomeDir(), "templates");
}

function getTemplatePath(name: string): string {
  return join(getTemplatesDir(), `${name}.json`);
}

async function readTemplate(name: string): Promise<Template | null> {
  try {
    return jsonParse(await readFile(getTemplatePath(name), "utf8")) as Template;
  } catch {
    return null;
  }
}

async function newHandler(name: string | undefined): Promise<void> {
  if (!name) {
    process.stderr.write("Usage: claude new <name>\n");
    process.exit(1);
  }
  const dir = getTemplatesDir();
  await mkdir(dir, { recursive: true });
  const template: Template = { name, body: "", createdAt: Date.now() };
  await writeFile(getTemplatePath(name), JSON.stringify(template, null, 2));
  process.stdout.write(`Created template '${name}'.\n`);
}

async function listHandler(): Promise<void> {
  const dir = getTemplatesDir();
  let files: string[];
  try {
    files = await readdir(dir);
  } catch (e) {
    if (isFsInaccessible(e)) {
      process.stdout.write("No templates found.\n");
      return;
    }
    throw e;
  }
  const names = files
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length))
    .sort();
  if (names.length === 0) {
    process.stdout.write("No templates found.\n");
    return;
  }
  process.stdout.write(names.join("\n") + "\n");
}

async function replyHandler(name: string | undefined): Promise<void> {
  if (!name) {
    process.stderr.write("Usage: claude reply <name>\n");
    process.exit(1);
  }
  const template = await readTemplate(name);
  if (!template) {
    process.stderr.write(`Template '${name}' not found.\n`);
    process.exit(1);
  }
  process.stdout.write(template.body + "\n");
}

export async function templatesMain(args: string[]): Promise<void> {
  switch (args[0]) {
    case "new":
      await newHandler(args[1]);
      break;
    case "list":
      await listHandler();
      break;
    case "reply":
      await replyHandler(args[1]);
      break;
  }
}
