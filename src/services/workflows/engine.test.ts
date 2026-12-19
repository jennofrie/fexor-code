import { describe, expect, test, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execute, parsePlan } from "./engine.js";
import { openStore, status, journalPath } from "./store.js";

const scratch: string[] = [];
function fixture(n = 64) {
  const root = mkdtempSync(join(tmpdir(), "workflow-"));
  scratch.push(root);
  const path = journalPath(root, "demo");
  const plan = parsePlan({
    version: 1,
    id: "demo",
    revision: "r1",
    items: Array.from({ length: n }, (_, i) => String(i)),
    maxAttempts: n + 2,
    steps: [{ op: "map", prompt: "test" }],
  });
  const opts = {
    path,
    signal: new AbortController().signal,
    scope: "fixture",
    resume: false,
    retryUnknown: false,
    concurrency: 1,
    staggerMs: 0,
    available: () => 1e10,
    worker: async (input: string) => input.split("\n").at(-1)!,
  };
  return { plan, opts };
}
afterEach(() => {
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("read-only workflow journal", () => {
  test("resume with 45 of 64 complete retries only the remaining 19", async () => {
    const { plan, opts } = fixture();
    const cancel = new AbortController();
    await expect(
      execute(plan, {
        ...opts,
        signal: cancel.signal,
        progress: (n) => {
          if (n.completed === 45) cancel.abort();
        },
      })
    ).rejects.toThrow();
    expect(status(opts.path).run).toMatchObject({
      state: "paused",
      attempts: 45,
    });
    const r = await execute(plan, { ...opts, resume: true });
    expect(r).toMatchObject({
      started: 19,
      completed: 19,
      reused: 45,
      items: plan.items,
    });
    expect((await execute(plan, { ...opts, resume: true })).started).toBe(0);
  });
  test("owner exclusion, stale completion, unconfirmed charge, corruption and context drift", async () => {
    const { plan, opts } = fixture(1);
    const store = openStore(opts.path, "demo", 3, false, false);
    try {
      expect(() => openStore(opts.path, "demo", 3, true, true)).toThrow(
        "owner"
      );
      const id = store.claim("0/0", 3);
      expect(() => store.finish("0/0", id + 1, "stale")).toThrow("Stale");
    } finally {
      store.close();
    }
    expect(() => openStore(opts.path, "demo", 3, true, false)).toThrow(
      "Unconfirmed"
    );
    const f = fixture(1);
    await execute(plan, f.opts);
    const next = { ...f.opts, resume: true };
    await expect(execute(plan, { ...next, scope: "changed" })).rejects.toThrow(
      "changed"
    );
    await expect(execute({ ...plan, revision: "r2" }, next)).rejects.toThrow(
      "changed"
    );
    const db = new Database(f.opts.path);
    db.run("UPDATE tasks SET result='changed'");
    db.close();
    await expect(execute(plan, next)).rejects.toThrow("Damaged");
  });
  test("process death releases ownership and never turns an uncertain attempt into a hit", () => {
    const { opts } = fixture(2);
    const storeUrl = new URL("./store.ts", import.meta.url).href;
    const code =
      `import {openStore} from ` +
      JSON.stringify(storeUrl) +
      `;
     const s=openStore(` +
      JSON.stringify(opts.path) +
      `,"scope",3,false,false)
     s.finish("0/0",s.claim("0/0",3),"confirmed","input")
     s.claim("0/1",3)
     process.kill(process.pid,"SIGKILL")`;
    const child = Bun.spawnSync([process.execPath, "-e", code]);
    expect(child.success).toBe(false);
    expect(status(opts.path).run.state).toBe("interrupted");
    expect(() => openStore(opts.path, "scope", 3, true, false)).toThrow(
      "Unconfirmed"
    );
    const s = openStore(opts.path, "scope", 3, true, true);
    try {
      expect(s.read("0/0", "input")).toBe("confirmed");
      expect(() => s.read("0/0", "other")).toThrow("Damaged");
      expect(s.read("0/1", "next")).toBeUndefined();
      expect(s.claim("0/1", 3)).toBe(3);
    } finally {
      s.close();
    }
  });
  test("bad worker output pauses, retry is explicit and durable", async () => {
    const { plan, opts } = fixture(3);
    plan.steps = [{ op: "map", prompt: "score", format: "json" }];
    await expect(
      execute(plan, { ...opts, worker: async () => "{bad" })
    ).rejects.toThrow("JSON");
    await expect(execute(plan, { ...opts, resume: true })).rejects.toThrow(
      "Unconfirmed"
    );
    const result = await execute(plan, {
      ...opts,
      resume: true,
      retryUnknown: true,
      worker: async () => "{}",
    });
    expect(result.completed).toBe(3);
    expect(status(opts.path).run).toMatchObject({ state: "done", attempts: 4 });
  });
  test("stage barrier, ordered dynamic map and deterministic reduction", async () => {
    const { plan, opts } = fixture(4);
    plan.items = ["red", "blue", "red", "yellow"];
    plan.steps = [
      { op: "filter", contains: "e" },
      { op: "unique" },
      { op: "take", count: 2 },
      ...plan.steps,
      { op: "join", separator: "+" },
      ...plan.steps,
    ];
    const result = await execute(plan, { ...opts, concurrency: 4 });
    expect(result).toMatchObject({ items: ["red+blue"], started: 3, peak: 2 });
  });
  test("zero matches short-circuit all calls and reject unsafe or invalid plans", async () => {
    const { plan, opts } = fixture(3);
    expect(() => parsePlan({ ...plan, steps: [{ op: "shell" }] })).toThrow();
    expect(() => parsePlan({ ...plan, id: "../a" })).toThrow();
    await expect(execute(plan, { ...opts, concurrency: 17 })).rejects.toThrow(
      "workers"
    );
    await expect(execute({ ...plan, maxAttempts: 2 }, opts)).rejects.toThrow(
      "budget"
    );
    plan.steps.unshift({ op: "filter", contains: "missing" });
    expect((await execute(plan, { ...opts, path: ":memory:" })).started).toBe(
      0
    );
  });
  test("cancellation while dispatched cannot silently reissue", async () => {
    const { plan, opts } = fixture(2);
    const c = new AbortController();
    await expect(
      execute(plan, {
        ...opts,
        signal: c.signal,
        worker: async () => {
          c.abort();
          return "late";
        },
      })
    ).rejects.toThrow();
    await expect(execute(plan, { ...opts, resume: true })).rejects.toThrow(
      "Unconfirmed"
    );
  });
  test("bounded 64-item fan-out at 1/2/4/8/16 and low memory", async () => {
    const { plan, opts } = fixture();
    for (const concurrency of [1, 2, 4, 8, 16]) {
      const r = await execute(plan, {
        ...opts,
        concurrency,
        path: ":memory:",
        worker: async (s) => {
          await Bun.sleep(s.endsWith("0") ? 3 : 1);
          return opts.worker(s);
        },
      });
      expect(r.peak).toBe(concurrency);
      expect(r.items).toEqual(plan.items);
    }
    expect(
      (await execute(plan, { ...opts, concurrency: 8, available: () => 1 }))
        .peak
    ).toBe(1);
  });
  test("stagger gate releases on leader completion, no warmup call", async () => {
    const { plan, opts } = fixture(8);
    let released = false;
    const r = await execute(plan, {
      ...opts,
      concurrency: 4,
      staggerMs: 5000,
      worker: async (s) => {
        if (s.endsWith("0")) {
          await Bun.sleep(10);
          released = true;
        } else expect(released).toBe(true);
        return opts.worker(s);
      },
    });
    expect(r.started).toBe(8);
  }, 2000);
});
