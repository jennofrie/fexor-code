const DEFAULT_TOOL_CONCURRENCY = 10;

/** Shared per-executor limit for independent calls. Invalid limits must not stall the queue. */
export function getMaxToolUseConcurrency(): number {
  const limit = Number(process.env.CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY);
  return Number.isSafeInteger(limit) && limit > 0
    ? limit
    : DEFAULT_TOOL_CONCURRENCY;
}
