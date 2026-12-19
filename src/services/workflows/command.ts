import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execute, parsePlan, type Worker } from "./engine.js";
import { digest, journalPath, status } from "./store.js";

function makeWorker(defaults: string[], record: (usd: number) => void): Worker {
  return (prompt, signal) =>
    new Promise<string>((resolve, reject) => {
      signal.throwIfAborted();
      const child = spawn(
        process.execPath,
        [
          ...defaults,
          "-p",
          "--output-format",
          "json",
          "--tools",
          "",
          "--strict-mcp-config",
          "--disable-slash-commands",
          "--no-session-persistence",
          "--max-turns",
          "1",
        ],
        {
          stdio: ["pipe", "pipe", "ignore"],
          env: {
            ...process.env,
            CLAUDE_CODE_DISABLE_SESSION_MEMORY: "1",
            FEXOR_TASK_LABELS: "off",
            FEXOR_RECOVERY_MODE: "conservative",
            CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1",
          },
        }
      );
      let failed = false;
      const stop = () => {
        failed = true;
        child.kill("SIGKILL");
      };
      signal.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, 300000);
      let length = 0;
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > 1048576) stop();
        else chunks.push(chunk);
      });
      child.on("error", () => {
        failed = true;
      });
      child.stdin.on("error", stop);
      child.stdout.on("error", stop);
      child.on("close", (code) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        try {
          if (!failed && code === 0) {
            const data = JSON.parse(Buffer.concat(chunks).toString());
            if (
              data.type === "result" &&
              data.subtype === "success" &&
              data.is_error === false &&
              data.stop_reason === "end_turn" &&
              typeof data.result === "string"
            ) {
              if (
                Number.isFinite(data.total_cost_usd) &&
                data.total_cost_usd >= 0
              )
                record(data.total_cost_usd);
              resolve(data.result);
              return;
            }
          }
        } catch {
          /* Do not put the raw reply in diagnostics. */
        }
        reject(Error("Worker did not confirm a complete answer"));
      });
      child.stdin.end(prompt);
    });
}

const usage =
  "workflow run|resume|status PLAN.json [--no-session-persistence | --retry-unknown]";
export async function workflowCommand(args: string[], defaults: string[]) {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const [action, file, flag] = args;
    if (action === "--help") {
      console.log(usage);
      return 0;
    }
    const ephemeral = flag === "--no-session-persistence";
    if (
      !file ||
      args.length > 3 ||
      !["run", "resume", "status"].includes(action ?? "") ||
      (flag !== undefined &&
        !(action === "run" && ephemeral) &&
        !(action === "resume" && flag === "--retry-unknown"))
    )
      throw Error(usage);
    const source = Bun.file(file);
    if (!source.size || source.size > 1048576)
      throw Error("Missing, empty or oversized workflow plan");
    const plan = parsePlan(
      await source.json().catch(() => {
        throw Error("Invalid plan JSON");
      })
    );
    const env = process.env;
    const root = env.CLAUDE_CONFIG_DIR || join(homedir(), ".fexor-code");
    const path = ephemeral ? ":memory:" : journalPath(root, plan.id);
    if (action === "status") {
      console.log(JSON.stringify(status(path)));
      return 0;
    }
    if (
      plan.steps.some((s) => s.op === "map") &&
      (!defaults.length ||
        !["deepseek", "refuseless"].includes(env.FEXOR_PROVIDER ?? ""))
    )
      throw Error("Use the configured Flash launcher for model workflows");
    const scope = digest([
      env.FEXOR_PROVIDER,
      env.ANTHROPIC_MODEL,
      env.ANTHROPIC_BASE_URL,
      env.CLAUDE_CODE_EFFORT_LEVEL,
      env.CLAUDE_CODE_MAX_OUTPUT_TOKENS,
      defaults,
      typeof MACRO === "undefined" ? null : MACRO.VERSION,
      defaults.map((arg, i) => {
        if (
          defaults[i - 1] !== "--append-system-prompt-file" &&
          defaults[i - 1] !== "--settings"
        )
          return null;
        const stat = statSync(arg, { throwIfNoEntry: false });
        return stat ? [stat.size, stat.mtimeMs] : null;
      }),
    ]);
    let estimatedUSD = 0;
    const worker = makeWorker(defaults, (usd) => {
      estimatedUSD += usd;
    });
    const result = await execute(plan, {
      path,
      scope,
      resume: action === "resume",
      retryUnknown: flag === "--retry-unknown",
      signal: controller.signal,
      concurrency: Number(env.FEXOR_WORKFLOW_CONCURRENCY ?? 4),
      staggerMs: Number(env.FEXOR_WORKFLOW_STAGGER_MS ?? 0),
      worker,
      progress: (counts) => console.error(JSON.stringify(counts)),
    });
    console.log(JSON.stringify({ ...result, estimatedUSD }));
    return 0;
  } catch (error) {
    console.error(
      controller.signal.aborted
        ? "Workflow interrupted"
        : error instanceof Error
          ? error.message
          : "Workflow failed"
    );
    return controller.signal.aborted ? 130 : 1;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
