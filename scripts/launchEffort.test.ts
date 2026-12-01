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
  env: Record<string, string | undefined>;
  args: string[];
  settings: { env?: Record<string, string>; model?: string };
  stderr: string;
};

async function launch(
  launcher: string,
  args: string[] = [],
  seedSettings?: object
): Promise<Capture> {
  const root = await mkdtemp(join(tmpdir(), "fexor-effort-test-"));
  temporaryRoots.push(root);
  const config = join(root, "config");
  await mkdir(config);
  if (seedSettings) {
    await writeFile(
      join(config, "settings.json"),
      JSON.stringify(seedSettings)
    );
  }
  await mkdir(join(root, ".claude"));
  const unaligned = join(root, ".claude", "unaligned.settings.json");
  await writeFile(
    unaligned,
    JSON.stringify({
      env: {
        ANTHROPIC_AUTH_TOKEN: "test",
        ANTHROPIC_API_KEY: "test",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
      },
    })
  );
  await chmod(unaligned, 0o600);
  await copyFile(join(repositoryRoot, launcher), join(root, launcher));
  await cp(join(repositoryRoot, "scripts"), join(root, "scripts"), {
    recursive: true,
  });
  const stub = join(root, "cli-dev");
  await writeFile(
    stub,
    `#!/usr/bin/env bun
if (process.argv.includes("--version")) process.exit(0);
console.log("CAPTURE" + JSON.stringify({ env: process.env, args: process.argv.slice(2) }));
`
  );
  await chmod(stub, 0o755);
  const child = Bun.spawn([join(root, launcher), ...args], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      FEXOR_AUTONOMY_PROMPT: "0",
      FEXOR_REFUSELESS_CONFIG_DIR: config,
      REFUSELESS_USE_PROXY: "0",
      REFUSELESS_API_KEY: "test",
      DEEPSEEK_USE_PROXY: "0",
      DEEPSEEK_API_KEY: "test",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const line = stdout.split("\n").find((l) => l.startsWith("CAPTURE"));
  if (!line) throw new Error(`no capture from ${launcher}: ${stderr}${stdout}`);
  const settings = await readFile(join(config, "settings.json"), "utf8")
    .then(JSON.parse)
    .catch(() => ({}));
  return { ...JSON.parse(line.slice("CAPTURE".length)), settings, stderr };
}

describe("launch-refuseless.sh effort isolation", () => {
  test("never writes per-session effort or model to shared settings env", async () => {
    const run = await launch("launch-refuseless.sh", ["--effort", "high"], {
      env: {
        CLAUDE_CODE_EFFORT_LEVEL: "max",
        ANTHROPIC_MODEL: "stale",
        KEEP_ME: "1",
      },
    });
    expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("high");
    expect(run.settings.env?.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    expect(run.settings.env?.ANTHROPIC_MODEL).toBeUndefined();
    expect(run.settings.env?.KEEP_ME).toBe("1");
  });

  test("keeps max as the default for DeepSeek and GLM", async () => {
    for (const model of ["fast", "standard", "glm"]) {
      const run = await launch("launch-refuseless.sh", ["--model", model]);
      expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("max");
      expect(run.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("786432");
    }
  });

  test("runs Kimi K3.1 Pro with Moonshot's recommended settings", async () => {
    const run = await launch("launch-refuseless.sh", ["--model", "kimi"]);
    expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("high");
    expect(run.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe("1048576");
    expect(run.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("1048576");
    expect(run.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe("131072");
    expect(run.args.join(" ")).toContain("--effort high");
    expect(run.args.join(" ")).toContain("--thinking enabled");
  });

  test("holds Kimi at high and says so when max is requested", async () => {
    const run = await launch("launch-refuseless.sh", [
      "--model=kimi",
      "--effort=max",
    ]);
    expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("high");
    expect(run.stderr).toContain("Kimi");
  });
});

for (const launcher of ["launch-deepseek.sh", "launch-abliteration.sh"]) {
  describe(`${launcher} effort`, () => {
    test("defaults to max", async () => {
      const run = await launch(launcher);
      expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("max");
    });
    test("--effort is not overridden by the launcher's env default", async () => {
      for (const args of [["--effort", "high"], ["--effort=high"]]) {
        const run = await launch(launcher, args);
        expect(run.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("high");
      }
    });
  });
}
