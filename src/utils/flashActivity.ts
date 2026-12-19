// In-memory only. Keep a short correlation suffix, never text or raw headers.
export const flashFallbacks = new WeakSet<object>();
const recent: string[] = [];
type Usage = {
  input_tokens?: number;
  cache_read_input_tokens?: number | null;
  output_tokens?: number;
};
type Bucket = {
  attempts: number;
  retries: number;
  completed: number;
  replayed: number;
  usd: number;
};
const buckets = new Map<string, Bucket>();
let searches = 0;

export function flashPurpose(source: string, agent = false) {
  if (source === "tool_use_summary_generation") return "labels";
  if (source.includes("compact")) return "compaction";
  if (source.includes("memory")) return "memory";
  if (agent || source.startsWith("agent")) return "agents";
  if (source.startsWith("repl_main") || source === "sdk") return "main";
  return "other";
}

export function startFlashAttempt(purpose: string, retry: boolean) {
  const stats = buckets.get(purpose) ?? {
    attempts: 0,
    retries: 0,
    completed: 0,
    replayed: 0,
    usd: 0,
  };
  buckets.set(purpose, stats);
  stats.attempts++;
  if (retry) stats.retries++;
  let settled = false;
  return (
    cost: number,
    replay = false,
    usage?: Usage,
    reference?: string | null
  ) => {
    if (settled) return;
    settled = true;
    if (usage) {
      const suffix =
        reference && /^req_[a-zA-Z0-9_-]{8,96}$/.test(reference)
          ? " …" + reference.slice(-8)
          : "";
      recent.push(
        `  ${purpose}${suffix}: ${usage.cache_read_input_tokens ?? "?"} cached, ${usage.input_tokens ?? "?"} fresh, ${usage.output_tokens ?? "?"} out${replay ? " (local replay)" : ""}`
      );
      if (recent.length > 8) recent.shift();
    }
    if (replay) stats.replayed++;
    else {
      stats.completed++;
      stats.usd += cost;
    }
  };
}

export function recordFlashSearch() {
  searches++;
}

export function flashActivity() {
  const lines = Array.from(
    buckets,
    ([name, b]) =>
      `  ${name}: ${b.attempts} attempts, ${b.retries} retries, ${b.completed} completed, ${b.replayed} replayed, ${b.attempts - b.completed - b.replayed} unsettled, $${b.usd.toFixed(6)}`
  );
  if (recent.length) lines.push("Recent settled usage", ...recent);
  if (searches)
    lines.push(`  Search: ${searches} uncached successes, price excluded`);
  return lines.length
    ? "\nFlash activity (this process, unsettled charges unknown)\n" +
        lines.join("\n")
    : "";
}
