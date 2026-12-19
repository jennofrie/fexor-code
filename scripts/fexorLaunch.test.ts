import { afterEach, describe, expect, test } from "bun:test";
import {
  chmod,
  cp,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repositoryRoot = resolve(dirname(import.meta.dir));
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true }))
  );
});

type Capture = {
  code: number;
  env: Record<string, string | undefined>;
  args: string[];
  settings: Record<string, unknown> & { env?: Record<string, string> };
  modelOptions: unknown[];
  stderr: string;
};

// Runs fexor-launch.sh against a stub cli-dev that prints its env and argv.
// No proxy, no network, HOME is a temporary directory.
async function launch(
  args: string[] = [],
  extraEnv: Record<string, string> = {},
  seedSettings?: object
): Promise<Capture> {
  const root = await mkdtemp(join(tmpdir(), "fexor-launch-test-"));
  temporaryRoots.push(root);
  const configs = {
    deepseek: join(root, "cfg-deepseek"),
    refuseless: join(root, "cfg-refuseless"),
  };
  for (const dir of Object.values(configs)) {
    await mkdir(dir);
    if (seedSettings) {
      await writeFile(join(dir, "settings.json"), JSON.stringify(seedSettings));
    }
  }
  await copyFile(
    join(repositoryRoot, "fexor-launch.sh"),
    join(root, "fexor-launch.sh")
  );
  await cp(join(repositoryRoot, "scripts"), join(root, "scripts"), {
    recursive: true,
  });
  await cp(join(repositoryRoot, "prompts"), join(root, "prompts"), {
    recursive: true,
  });
  const stub = join(root, "cli-dev");
  await writeFile(
    stub,
    `#!/usr/bin/env bun
console.log("CAPTURE" + JSON.stringify({ env: process.env, args: process.argv.slice(2) }));
`
  );
  await chmod(stub, 0o755);
  const child = Bun.spawn([join(root, "fexor-launch.sh"), ...args], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      FEXOR_DEEPSEEK_CONFIG_DIR: configs.deepseek,
      FEXOR_REFUSELESS_CONFIG_DIR: configs.refuseless,
      DEEPSEEK_USE_PROXY: "0",
      REFUSELESS_USE_PROXY: "0",
      DEEPSEEK_API_KEY: "test-ds",
      REFUSELESS_API_KEY: "test-rl",
      // Leaked from another provider; must never reach the CLI.
      ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-5",
      ANTHROPIC_BASE_URL: "https://example.invalid",
      ...extraEnv,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const line = stdout.split("\n").find((l) => l.startsWith("CAPTURE"));
  const captured = line
    ? JSON.parse(line.slice("CAPTURE".length))
    : { env: {}, args: [] };
  const profileDir =
    (captured.env.CLAUDE_CONFIG_DIR as string) ?? configs.deepseek;
  const settings = await readFile(join(profileDir, "settings.json"), "utf8")
    .then(JSON.parse)
    .catch(() => ({}));
  const modelOptions = await readFile(join(profileDir, ".claude.json"), "utf8")
    .then((t) => JSON.parse(t).additionalModelOptionsCache ?? [])
    .catch(() => []);
  return { code, ...captured, settings, modelOptions, stderr };
}

const SLOTS = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
];

describe("fexor-launch.sh deepseek (default)", () => {
  test("scopes Flash discovery to the default, preserves explicit opt-out", async () => {
    const normal = await launch();
    expect(normal.env.FEXOR_FLASH_TOOL_SEARCH).toBe("1");
    expect(normal.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS).toBe("1");
    const off = await launch([], { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1" });
    expect(off.env.FEXOR_FLASH_TOOL_SEARCH).toBeUndefined();
  });

  test("pins every slot to deepseek-flash at effort max", async () => {
    const run = await launch();
    expect(run.code).toBe(0);
    for (const slot of SLOTS) expect(run.env[slot]).toBe("deepseek-flash[1m]");
    expect(run.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("deepseek-flash");
    expect(run.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe("deepseek-flash");
    expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("max");
    expect(run.env.ANTHROPIC_BASE_URL).toBe(
      "https://api.deepseek.com/anthropic"
    );
    expect(run.env.ANTHROPIC_AUTH_TOKEN).toBe("test-ds");
    expect(run.env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBe("0");
    expect(run.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("786432");
    expect(run.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe("1048576");
    expect(run.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe("64000");
    expect(run.env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME).toContain("1214");
    const argv = run.args.join(" ");
    expect(argv).toContain("--model deepseek-flash[1m]");
    expect(argv).toContain("--effort max");
    expect(argv).toContain("--thinking enabled");
    expect(argv).toContain("--append-system-prompt-file");
    expect(argv).not.toContain("--setting-sources");
  });

  test("--effort wins over the default and reaches the env", async () => {
    for (const args of [["--effort", "high"], ["--effort=high"]]) {
      const run = await launch(args);
      expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("high");
      expect(run.args.filter((a) => a === "--effort")).toHaveLength(1);
    }
  });

  test("only offers the one vision model in /model", async () => {
    const run = await launch();
    expect(run.modelOptions).toHaveLength(1);
    expect(JSON.stringify(run.modelOptions)).toContain("deepseek-flash[1m]");
    expect(JSON.stringify(run.modelOptions)).not.toContain("v4-pro");
  });
});

describe("fexor-launch.sh refuseless", () => {
  test("pins every slot to the fast abliterated model at effort high", async () => {
    const run = await launch(["refuseless"]);
    expect(run.code).toBe(0);
    for (const slot of [
      ...SLOTS,
      "ANTHROPIC_DEFAULT_HAIKU_MODEL",
      "CLAUDE_CODE_SUBAGENT_MODEL",
    ]) {
      expect(run.env[slot]).toBe("deepseek-v4.1-flash-abliterated-fast");
    }
    expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("high");
    expect(run.env.MAX_THINKING_TOKENS).toBe("16000");
    expect(run.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe("131072");
    expect(run.env.ANTHROPIC_BASE_URL).toBe("https://api.refuseless.com");
    expect(run.env.ANTHROPIC_AUTH_TOKEN).toBe("test-rl");
    expect(run.env.CLAUDE_CONFIG_DIR).toContain("cfg-refuseless");
  });

  test("max effort uses the gateway's max thinking band", async () => {
    for (const args of [
      ["refuseless", "--effort", "max"],
      ["--profile=refuseless", "--effort=max"],
    ]) {
      const run = await launch(args);
      expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("max");
      expect(run.env.MAX_THINKING_TOKENS).toBe("31999");
    }
  });

  test("rejects efforts the profile does not support", async () => {
    const run = await launch(["refuseless", "--effort", "low"]);
    expect(run.code).not.toBe(0);
    expect(run.stderr).toContain("high max");
  });
});

describe("fexor-launch.sh shared rules", () => {
  test("never writes effort, model or an allowlist to settings.json", async () => {
    const run = await launch(
      ["refuseless", "--effort", "max"],
      {},
      {
        model: "stale",
        availableModels: ["stale"],
        env: {
          CLAUDE_CODE_EFFORT_LEVEL: "high",
          ANTHROPIC_MODEL: "stale",
          KEEP_ME: "1",
        },
      }
    );
    expect(run.settings.model).toBeUndefined();
    expect(run.settings.availableModels).toBeUndefined();
    expect(run.settings.env?.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    expect(run.settings.env?.ANTHROPIC_MODEL).toBeUndefined();
    expect(run.settings.env?.KEEP_ME).toBe("1");
  });

  test("--model is refused (one model per profile)", async () => {
    const run = await launch(["--model", "deepseek-v4-pro"]);
    expect(run.code).not.toBe(0);
    expect(run.stderr).toContain("fixed per profile");
  });

  test("unknown profile is an error", async () => {
    const run = await launch(["--profile", "glm"]);
    expect(run.code).not.toBe(0);
  });

  test("claude flags pass through untouched", async () => {
    const run = await launch(["deepseek", "--continue", "-p", "hi there"]);
    expect(run.args.slice(-3)).toEqual(["--continue", "-p", "hi there"]);
  });

  test("FEXOR_AUTONOMY_PROMPT=0 drops the addendum", async () => {
    const run = await launch([], { FEXOR_AUTONOMY_PROMPT: "0" });
    expect(run.args.join(" ")).not.toContain("--append-system-prompt");
  });

  test("coding harness is opt-in and adds prompt plus LSP settings", async () => {
    const run = await launch([], { FEXOR_CODING_HARNESS: "1" });
    expect(run.env.FEXOR_CODING_HARNESS).toBe("1");
    expect(run.env.FEXOR_ENABLE_VERIFICATION_AGENT).toBe("1");
    const argv = run.args.join(" ");
    expect(argv).toContain("--append-system-prompt ");
    expect(argv).toContain("--setting-sources");
    expect(argv).toContain("harness-lsp-settings.json");
  });
});
