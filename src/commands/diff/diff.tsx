import type { LocalJSXCommandCall } from "../../types/command.js";

export const call: LocalJSXCommandCall = async (onDone, context) => {
  if (context.supportsDiffPanel) {
    context.setAppState((prev) => ({
      ...prev,
      diffPanelOpen: !prev.diffPanelOpen,
    }));
    onDone(undefined, { display: "skip" });
    return null;
  }
  if (context.renderDiffDialog)
    return context.renderDiffDialog(onDone, context.messages);
  onDone("Diff requires an interactive terminal.", { display: "system" });
  return null;
};
