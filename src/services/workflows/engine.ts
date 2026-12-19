import { freemem } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod/v4";
import { digest, openStore } from "./store.js";

const text = z.string().trim().min(1).max(32768);
const name = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
const spec = z.strictObject({
  version: z.literal(1),
  id: name,
  revision: text,
  items: z.array(z.string().min(1).max(32768)).min(1).max(1000),
  maxAttempts: z.number().int().min(1).max(1000),
  steps: z
    .array(
      z.discriminatedUnion("op", [
        z.strictObject({
          op: z.literal("map"),
          prompt: text,
          format: z.enum(["text", "json"]).default("text"),
        }),
        z.strictObject({ op: z.literal("filter"), contains: text }),
        z.strictObject({ op: z.literal("unique") }),
        z.strictObject({
          op: z.literal("take"),
          count: z.number().int().min(1).max(1000),
        }),
        z.strictObject({
          op: z.literal("join"),
          separator: z.string().max(80),
        }),
      ])
    )
    .min(1)
    .max(32),
});
export type Plan = z.infer<typeof spec>;
export function parsePlan(value: unknown): Plan {
  const parsed = spec.safeParse(value);
  if (!parsed.success)
    throw Error(
      "Invalid workflow plan at " + parsed.error.issues[0]?.path.join(".")
    );
  return parsed.data;
}
export type Worker = (prompt: string, signal: AbortSignal) => Promise<string>;
type Options = {
  path: string;
  scope: string;
  resume: boolean;
  retryUnknown: boolean;
  signal: AbortSignal;
  concurrency: number;
  staggerMs: number;
  worker: Worker;
  available?: () => number;
  progress?: (counts: {
    started: number;
    reused: number;
    completed: number;
    peak: number;
  }) => void;
};
function validate(value: string, format: "text" | "json") {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    Buffer.byteLength(value) > 65536
  )
    throw Error("Empty or oversized worker result");
  if (format === "json") {
    try {
      const parsed = JSON.parse(value);
      if (!parsed || typeof parsed !== "object") throw Error();
    } catch {
      throw Error("Expected a JSON object or array");
    }
  }
  return value;
}

export async function execute(plan: Plan, opts: Options) {
  const { signal, concurrency, staggerMs } = opts;
  if (
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 16 ||
    !Number.isInteger(staggerMs) ||
    staggerMs < 0 ||
    staggerMs > 5000
  )
    throw Error("Expected 1–16 workers and 0–5000 ms stagger");
  signal.throwIfAborted();
  const store = openStore(
    opts.path,
    digest([1, opts.scope, plan]),
    plan.maxAttempts,
    opts.resume,
    opts.retryUnknown
  );
  const counts = { started: 0, reused: 0, completed: 0, peak: 0 };
  try {
    let items = plan.items;
    for (const [stage, step] of plan.steps.entries()) {
      signal.throwIfAborted();
      if (!items.length) break;
      switch (step.op) {
        case "unique":
          items = [...new Set(items)];
          break;
        case "filter":
          items = items.filter((s) => s.includes(step.contains));
          break;
        case "take":
          items = items.slice(0, step.count);
          break;
        case "join":
          items = [items.join(step.separator)];
          break;
        case "map": {
          const { prompt, format } = step;
          const output = new Array<string>(items.length);
          const pending: number[] = [];
          for (const [i, value] of items.entries()) {
            if (Buffer.byteLength(value) > 131072)
              throw Error("Item exceeds 128 KiB");
            const saved = store.read(stage + "/" + i, value);
            if (saved === undefined) pending.push(i);
            else {
              output[i] = validate(saved, step.format);
              counts.reused++;
            }
          }
          // Each stage is a barrier. A reducer never sees partial input.
          let next = 0,
            active = 0,
            failure: Error | undefined;
          const release = new AbortController();
          async function drain(lane: number) {
            while (!failure && next < pending.length && !signal.aborted) {
              if (lane > 0 && (opts.available ?? freemem)() < 512 * 1024 * 1024)
                return;
              const index = pending[next++]!;
              const slot = stage + "/" + index;
              let attempt: number | undefined;
              try {
                counts.peak = Math.max(counts.peak, ++active);
                attempt = store.claim(slot, plan.maxAttempts);
                counts.started++;
                const value = await opts.worker(
                  prompt + "\n\n" + items[index],
                  signal
                );
                signal.throwIfAborted();
                store.finish(
                  slot,
                  attempt,
                  validate(value, format),
                  items[index]
                );
                attempt = undefined;
                output[index] = value;
                counts.completed++;
                opts.progress?.({ ...counts });
              } catch (error) {
                failure ??=
                  error instanceof Error
                    ? error
                    : Error("Workflow interrupted");
                if (attempt !== undefined) store.finish(slot, attempt);
              } finally {
                active--;
                release.abort();
              }
            }
          }
          const jobs: Promise<void>[] = [];
          if (pending.length) {
            store.checkBudget(pending.length, plan.maxAttempts);
            const leader = drain(0);
            jobs.push(leader);
            if (staggerMs && pending.length > 1 && concurrency > 1) {
              const timer = delay(staggerMs, undefined, {
                signal: release.signal,
              }).catch(() => {});
              await timer;
              release.abort();
            }
            for (let i = 1; i < Math.min(pending.length, concurrency); i++)
              jobs.push(drain(i));
          }
          const settled = await Promise.allSettled(jobs);
          signal.throwIfAborted();
          if (failure) throw failure;
          if (
            settled.some((s) => s.status === "rejected") ||
            next !== pending.length
          )
            throw Error("Incomplete workflow stage");
          items = output;
        }
      }
    }
    store.state("done");
    return { ...counts, items };
  } catch (error) {
    store.state("paused");
    throw error;
  } finally {
    store.close();
  }
}
