import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function journalPath(root: string, id: string) {
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(id)) throw Error("Invalid workflow id");
  return join(root, "workflows", digest(realpathSync(".")), id + ".sqlite");
}

export function status(path: string) {
  if (!existsSync(path)) throw Error("Unknown workflow");
  const db = new Database(path, { readonly: true });
  try {
    const run = db
      .query("SELECT state, attempts, total AS maxAttempts FROM run")
      .get() as { state: string };
    const steps = db
      .query("SELECT slot,state,attempt FROM tasks ORDER BY slot")
      .all() as { state: string }[];
    if (run?.state === "active") {
      const probe = new Database(path + ".owner");
      try {
        probe.exec("BEGIN IMMEDIATE");
        run.state = "interrupted";
        for (const row of steps)
          if (row.state === "active") row.state = "unknown";
      } catch {
        /* An active writer still owns the run. */
      } finally {
        probe.close();
      }
    }
    return { run, steps };
  } finally {
    db.close();
  }
}

// A separate SQLite writer lock spans the run. OS process death releases
// ownership without time-based takeover of a slow but still active writer.
export function openStore(
  path: string,
  identity: string,
  total: number,
  resume: boolean,
  retryUnknown: boolean
) {
  const memory = path === ":memory:";
  if (resume && (memory || !existsSync(path)))
    throw Error("No persistent run to resume");
  if (!memory) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = new Database(memory ? path : path + ".owner");
  let handle: Database | undefined;
  function close() {
    try {
      handle?.close();
    } finally {
      lock.close();
    }
  }
  try {
    try {
      lock.exec("BEGIN IMMEDIATE");
    } catch {
      throw Error("Workflow owner lock unavailable");
    }
    const db = (handle = new Database(path));
    db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS run(identity TEXT PRIMARY KEY, state TEXT, attempts INTEGER, total INTEGER);
      CREATE TABLE IF NOT EXISTS tasks(slot TEXT PRIMARY KEY, state TEXT, attempt INTEGER, result TEXT, checksum TEXT);
      CREATE TABLE IF NOT EXISTS history(attempt INTEGER PRIMARY KEY, slot TEXT, state TEXT);`);
    const prior = db.query("SELECT identity FROM run").get() as {
      identity: string;
    } | null;
    if (prior && !resume)
      throw Error("Workflow already exists. Inspect status before resume");
    if (resume && prior?.identity !== identity)
      throw Error("Plan, context or profile changed. Use a new workflow id");
    if (
      resume &&
      !retryUnknown &&
      db.query("SELECT 1 FROM tasks WHERE state != 'done' LIMIT 1").get()
    )
      throw Error(
        "Unconfirmed attempt. Check charges before using --retry-unknown"
      );
    db.transaction(() => {
      if (!prior)
        db.run("INSERT INTO run VALUES (?, 'active', 0, ?)", [identity, total]);
      db.run("UPDATE history SET state='unknown' WHERE state='active'");
      db.run("UPDATE run SET state='active'");
    })();
    return {
      close,
      read(slot: string, input: string) {
        const row = db
          .query(
            "SELECT result, checksum FROM tasks WHERE slot=? AND state='done'"
          )
          .get(slot) as { result: string; checksum: string } | null;
        if (!row) {
          if (
            db
              .query("SELECT 1 FROM history WHERE slot=? AND state='done'")
              .get(slot)
          )
            throw Error(
              "Missing result for " + slot + ". Start a new workflow"
            );
          return undefined;
        }
        if (
          typeof row.result !== "string" ||
          !row.result.trim() ||
          digest([identity, slot, input, row.result]) !== row.checksum
        )
          throw Error("Damaged result for " + slot + ". Start a new workflow");
        return row.result;
      },
      checkBudget(count: number, limit: number) {
        const row = db.query("SELECT attempts FROM run").get() as {
          attempts: number;
        };
        if (count + row.attempts > limit)
          throw Error("Workflow worker budget exhausted");
      },
      claim: db.transaction((slot: string, limit: number) => {
        const row = db
          .query(
            "UPDATE run SET attempts=attempts+1 WHERE attempts<? RETURNING attempts"
          )
          .get(limit) as { attempts: number } | null;
        if (!row) throw Error("Workflow worker budget exhausted");
        db.run("INSERT INTO history VALUES(?,?,'active')", [
          row.attempts,
          slot,
        ]);
        db.run(
          "INSERT OR REPLACE INTO tasks VALUES(?, 'active', ?, NULL, NULL)",
          [slot, row.attempts]
        );
        return row.attempts;
      }),
      finish: db.transaction(
        (slot: string, attempt: number, result?: string, input?: string) => {
          const state = result === undefined ? "unknown" : "done";
          const updated = db.run(
            "UPDATE tasks SET state=?, result=?, checksum=? WHERE slot=? AND attempt=? AND state='active'",
            [
              state,
              result ?? null,
              result === undefined
                ? null
                : digest([identity, slot, input, result]),
              slot,
              attempt,
            ]
          );
          if (updated.changes !== 1) throw Error("Stale workflow completion");
          db.run("UPDATE history SET state=? WHERE attempt=?", [
            state,
            attempt,
          ]);
        }
      ),
      state(state: "paused" | "done") {
        db.run("UPDATE run SET state=?", [state]);
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
