import { createContext, type ComponentType } from "react";

// The interactive root owns both views. Headless command loading must not
// initialize Ink or pull the REPL back into the command registry.
type Done = (
  result?: string,
  options?: {
    display?: "system" | "skip" | "user";
    nextInput?: string;
    submitNextInput?: boolean;
  }
) => void;

export const DiffHost = createContext<{
  Dialog: ComponentType<{ messages: unknown[]; onDone: Done }>;
  Panel: ComponentType<{
    messages: unknown[];
    onClose: () => void;
    onAttach: (patch: string) => void;
  }>;
} | null>(null);

/** Keep the shell text out of a review draft and never overwrite an occupied stash. */
export function planDiffAttachment(
  mode: string,
  draft: string,
  cursor: number,
  occupied: boolean,
  patch: string
) {
  if (mode !== "prompt" && mode !== "bash") return null;
  if (mode === "bash" && draft && occupied) return null;
  const append = mode === "prompt" && draft.length > 0;
  return {
    stash: mode === "bash" && draft.length > 0,
    text: append ? draft + "\n\n" + patch : patch,
    cursor: append ? cursor : patch.length,
  };
}
