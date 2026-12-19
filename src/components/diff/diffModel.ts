import type { StructuredPatchHunk } from "diff";
import type { DiffData } from "../../hooks/useDiffData.js";
import type { TurnDiff } from "../../hooks/useTurnDiffs.js";

export function turnData(turn: TurnDiff): DiffData {
  const changes = [...turn.files.values()];
  return {
    stats: {
      filesCount: turn.stats.filesChanged,
      linesAdded: turn.stats.linesAdded,
      linesRemoved: turn.stats.linesRemoved,
    },
    files: changes
      .map((f) => ({
        path: f.filePath,
        linesAdded: f.linesAdded,
        linesRemoved: f.linesRemoved,
        isBinary: false,
        isLargeFile: false,
        isTruncated: false,
        isNewFile: f.isNewFile,
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    hunks: new Map(changes.map((f) => [f.filePath, f.hunks])),
    loading: false,
  };
}

export function clamp(index: number, count: number) {
  return Math.max(0, Math.min(index, count - 1));
}

export function formatDiffForPrompt(
  filePath: string,
  hunks: StructuredPatchHunk[]
): string {
  const patch = hunks
    .map(
      (hunk) =>
        `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n${hunk.lines.join("\n")}`
    )
    .join("\n");
  return `Review the following working-tree diff for ${filePath}. Ask me before making unrelated changes.\n\n<diff file="${filePath}">\n${patch}\n</diff>`;
}
