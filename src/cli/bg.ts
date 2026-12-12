/**
 * Background session management for `claude ps|logs|attach|kill` and
 * `claude --bg` / `--background`. Dynamically imported by the CLI entrypoint
 * only when one of those subcommands/flags is dispatched (BG_SESSIONS).
 *
 * The registry is the same `~/.claude/sessions/<pid>.json` directory written
 * by registerSession() in utils/concurrentSessions.ts. Each running top-level
 * CLI session writes a PID file there; these handlers read, tail, attach to,
 * and kill those sessions, and `--bg` spawns a new detached session that
 * registers its own PID file (via CLAUDE_CODE_SESSION_KIND=bg) on startup.
 */

import { spawn } from "child_process";
import { createReadStream, openSync } from "fs";
import { mkdir, readdir, readFile } from "fs/promises";
import { join } from "path";
import { getClaudeConfigHomeDir } from "../utils/envUtils.js";
import { isFsInaccessible } from "../utils/errors.js";
import { isProcessRunning } from "../utils/genericProcessUtils.js";
import { jsonParse } from "../utils/slowOperations.js";

/** Subset of the PID-file JSON written by registerSession() that ps/kill use. */
type SessionRecord = {
  pid: number;
  sessionId?: string;
  cwd?: string;
  startedAt?: number;
  updatedAt?: number;
  kind?: string;
  status?: string;
  waitingFor?: string;
  entrypoint?: string;
  name?: string;
  logPath?: string;
  agent?: string;
};

function getSessionsDir(): string {
  return join(getClaudeConfigHomeDir(), "sessions");
}

/** Where a `--bg` session's stdout/stderr log is written, keyed by PID. */
function getBgLogPath(pid: number): string {
  return join(getSessionsDir(), `${pid}.log`);
}

/**
 * Read every PID file in the registry, dropping malformed and dead entries.
 * Dead (non-running) sessions are skipped but not swept here — sweeping is
 * owned by countConcurrentSessions(); ps stays read-only.
 */
async function readLiveSessions(): Promise<SessionRecord[]> {
  const dir = getSessionsDir();
  let files: string[];
  try {
    files = await readdir(dir);
  } catch (e) {
    if (isFsInaccessible(e)) return [];
    throw e;
  }

  const sessions: SessionRecord[] = [];
  for (const file of files) {
    // Only `<pid>.json` is a session record (matches the strict guard in
    // countConcurrentSessions — `.log` and other files are ignored).
    if (!/^\d+\.json$/.test(file)) continue;
    let record: SessionRecord;
    try {
      record = jsonParse(
        await readFile(join(dir, file), "utf8")
      ) as SessionRecord;
    } catch {
      continue;
    }
    if (typeof record.pid !== "number") continue;
    if (!isProcessRunning(record.pid)) continue;
    sessions.push(record);
  }
  sessions.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  return sessions;
}

/**
 * Resolve a user-supplied target (PID, session name, or short session-id
 * prefix) to a live session record. Returns null if nothing matches.
 */
async function resolveTarget(
  target: string | undefined
): Promise<SessionRecord | null> {
  const sessions = await readLiveSessions();
  if (sessions.length === 0) return null;

  if (!target) {
    // No target: only unambiguous if exactly one session is running.
    return sessions.length === 1 ? sessions[0]! : null;
  }

  const byPid = sessions.find((s) => String(s.pid) === target);
  if (byPid) return byPid;
  const byName = sessions.find((s) => s.name === target);
  if (byName) return byName;
  const bySession = sessions.find((s) => s.sessionId?.startsWith(target));
  return bySession ?? null;
}

function formatAge(startedAt: number | undefined): string {
  if (!startedAt) return "-";
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function pad(value: string, width: number): string {
  return value.length >= width
    ? value
    : value + " ".repeat(width - value.length);
}

/** `claude ps` — list live background/interactive sessions in a table. */
export async function psHandler(_args: string[]): Promise<void> {
  const sessions = await readLiveSessions();
  if (sessions.length === 0) {
    process.stdout.write("No active Claude Code sessions.\n");
    return;
  }

  const rows = sessions.map((s) => ({
    pid: String(s.pid),
    kind: s.kind ?? "interactive",
    status: s.status ?? "-",
    age: formatAge(s.startedAt),
    name: s.name ?? s.sessionId?.slice(0, 8) ?? "-",
    cwd: s.cwd ?? "-",
  }));

  const widths = {
    pid: Math.max(3, ...rows.map((r) => r.pid.length)),
    kind: Math.max(4, ...rows.map((r) => r.kind.length)),
    status: Math.max(6, ...rows.map((r) => r.status.length)),
    age: Math.max(3, ...rows.map((r) => r.age.length)),
    name: Math.max(4, ...rows.map((r) => r.name.length)),
  };

  const header = [
    pad("PID", widths.pid),
    pad("KIND", widths.kind),
    pad("STATUS", widths.status),
    pad("AGE", widths.age),
    pad("NAME", widths.name),
    "CWD",
  ].join("  ");
  process.stdout.write(header + "\n");

  for (const r of rows) {
    process.stdout.write(
      [
        pad(r.pid, widths.pid),
        pad(r.kind, widths.kind),
        pad(r.status, widths.status),
        pad(r.age, widths.age),
        pad(r.name, widths.name),
        r.cwd,
      ].join("  ") + "\n"
    );
  }
}

/** `claude logs [target]` — stream a background session's captured output. */
export async function logsHandler(target: string | undefined): Promise<void> {
  const session = await resolveTarget(target);
  if (!session) {
    process.stderr.write(
      target
        ? `No matching session for "${target}".\n`
        : "No background session to read logs from. Pass a PID or name.\n"
    );
    process.exitCode = 1;
    return;
  }

  const logPath = session.logPath ?? getBgLogPath(session.pid);
  await new Promise<void>((resolve) => {
    const stream = createReadStream(logPath, { encoding: "utf8" });
    stream.on("data", (chunk) => process.stdout.write(chunk));
    stream.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") {
        process.stderr.write(`No log file for session ${session.pid}.\n`);
      } else {
        process.stderr.write(`Failed to read logs: ${e.message}\n`);
      }
      process.exitCode = 1;
      resolve();
    });
    stream.on("end", resolve);
  });
}

/**
 * `claude attach [target]` — attach to a `--bg` session's tmux window. The
 * bg spawn runs the REPL inside a detached tmux session named after the PID,
 * so attaching is a straight `tmux attach`.
 */
export async function attachHandler(target: string | undefined): Promise<void> {
  const session = await resolveTarget(target);
  if (!session) {
    process.stderr.write(
      target
        ? `No matching session for "${target}".\n`
        : "No background session to attach to. Pass a PID or name.\n"
    );
    process.exitCode = 1;
    return;
  }

  const tmuxName = bgTmuxName(session.pid);
  await new Promise<void>((resolve) => {
    const child = spawn("tmux", ["attach-session", "-t", tmuxName], {
      stdio: "inherit",
    });
    child.on("error", (e) => {
      process.stderr.write(
        `Failed to attach (is tmux installed?): ${e.message}\n`
      );
      process.exitCode = 1;
      resolve();
    });
    child.on("exit", (code) => {
      if (code && code !== 0) process.exitCode = code;
      resolve();
    });
  });
}

/** `claude kill [target]` — terminate a background session by PID. */
export async function killHandler(target: string | undefined): Promise<void> {
  const session = await resolveTarget(target);
  if (!session) {
    process.stderr.write(
      target
        ? `No matching session for "${target}".\n`
        : "No background session to kill. Pass a PID or name.\n"
    );
    process.exitCode = 1;
    return;
  }

  try {
    // SIGTERM lets the child run its cleanup (unlink its PID file) before
    // exit. The registry's stale-file sweep handles the case where it doesn't.
    process.kill(session.pid, "SIGTERM");
    process.stdout.write(`Killed session ${session.pid}.\n`);
  } catch (e) {
    process.stderr.write(
      `Failed to kill session ${session.pid}: ${(e as Error).message}\n`
    );
    process.exitCode = 1;
  }
}

/** Deterministic tmux session name for a backgrounded PID. */
function bgTmuxName(pid: number): string {
  return `claude-bg-${pid}`;
}

/**
 * `claude --bg <args>` — spawn a detached background session.
 *
 * Strips the `--bg`/`--background` flag, then re-execs the current binary
 * with the remaining args inside a detached process whose stdout/stderr are
 * redirected to a per-session log file. The child sets
 * CLAUDE_CODE_SESSION_KIND=bg so its registerSession() call records it as a
 * background session (with logPath) in the registry.
 */
export async function handleBgFlag(args: string[]): Promise<void> {
  const childArgs = args.filter((a) => a !== "--bg" && a !== "--background");

  // Ensure the registry dir exists before we open the log file under it and
  // before the child's registerSession() writes its PID file.
  await mkdir(getSessionsDir(), { recursive: true, mode: 0o700 });

  // spawn() needs the stdio fds up front, before the child PID is known, so
  // the log path can't be keyed by PID. Use a parent-PID + timestamp name so
  // concurrent `--bg` spawns don't collide, and hand the child the same path
  // via CLAUDE_CODE_SESSION_LOG so its registry record's logPath points here.
  const execPath = process.execPath;
  const scriptPath = process.argv[1];
  const logPath = join(getSessionsDir(), `bg-${Date.now()}-${process.pid}.log`);
  const logFd = openSync(logPath, "a");

  const child = spawn(
    execPath,
    scriptPath ? [scriptPath, ...childArgs] : childArgs,
    {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: {
        ...process.env,
        CLAUDE_CODE_SESSION_KIND: "bg",
        CLAUDE_CODE_SESSION_LOG: logPath,
      },
    }
  );

  child.unref();

  if (child.pid != null) {
    process.stdout.write(
      `Started background session ${child.pid}.\n` +
        `  logs:   claude logs ${child.pid}\n` +
        `  attach: claude attach ${child.pid}\n` +
        `  kill:   claude kill ${child.pid}\n`
    );
  } else {
    process.stderr.write("Failed to start background session.\n");
    process.exitCode = 1;
  }
}
