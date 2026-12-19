export type SendNowAction = "background" | "interrupt";

export function getSendNowAction(
  streamMode: string,
  hasQueuedShellCommand = false
): SendNowAction {
  if (hasQueuedShellCommand) return "interrupt";
  return streamMode === "tool-use" || streamMode === "tool-input"
    ? "background"
    : "interrupt";
}
