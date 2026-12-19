export const DEFAULT_MAX_CONCURRENT_SUBAGENTS = 20;

function getMaxConcurrentSubagents(): number {
  const raw = Number(process.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS);
  return Number.isFinite(raw) && raw >= 1
    ? Math.floor(raw)
    : DEFAULT_MAX_CONCURRENT_SUBAGENTS;
}

type Waiter = {
  resolve: (release: () => void) => void;
  reject: (reason: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

let activeAgents = 0;
const waiters: Waiter[] = [];

function newRelease(): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeAgents = Math.max(0, activeAgents - 1);
    drainWaiters();
  };
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error("Agent slot acquisition aborted");
}

function drainWaiters(): void {
  const limit = getMaxConcurrentSubagents();
  while (activeAgents < limit && waiters.length > 0) {
    const waiter = waiters.shift()!;
    if (waiter.signal?.aborted) {
      waiter.onAbort?.();
      continue;
    }
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener("abort", waiter.onAbort);
    }
    activeAgents += 1;
    waiter.resolve(newRelease());
  }
}

/** Acquire a top-level subagent slot. The returned release is idempotent. */
export function acquireAgentSlot(signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  if (activeAgents < getMaxConcurrentSubagents() && waiters.length === 0) {
    activeAgents += 1;
    return Promise.resolve(newRelease());
  }

  return new Promise((resolve, reject) => {
    const waiter: Waiter = { resolve, reject, signal };
    if (signal) {
      waiter.onAbort = () => {
        const index = waiters.indexOf(waiter);
        if (index !== -1) waiters.splice(index, 1);
        reject(abortReason(signal));
      };
      signal.addEventListener("abort", waiter.onAbort, { once: true });
    }
    waiters.push(waiter);
  });
}
