import { useEffect, useMemo, useState } from "react";
import { useDiffData } from "../../hooks/useDiffData.js";
import { useTurnDiffs } from "../../hooks/useTurnDiffs.js";
import { useTerminalSize } from "../../hooks/useTerminalSize.js";

import { Box, Text } from "../../ink.js";
import ScrollBox from "../../ink/components/ScrollBox.js";
import { plural } from "../../utils/stringUtils.js";
import { DiffDetailView } from "./DiffDetailView.js";
import { formatDiffForPrompt, turnData, clamp } from "./diffModel.js";

type Props = {
  messages: Parameters<typeof useTurnDiffs>[0];
  onClose: () => void;
  onAttach: (input: string) => void;
};

export function DiffPanel({ messages, onClose, onAttach }: Props) {
  const git = useDiffData(2000);
  const { columns } = useTerminalSize();
  const turns = useTurnDiffs(messages);
  const [turnId, setTurnId] = useState<number | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const turn = turns.find((candidate) => candidate.turnIndex === turnId);
  const data = useMemo(() => (turn ? turnData(turn) : git), [turn, git, turns]);
  const { files, stats } = data;
  const file =
    selectedPath === null
      ? files[0]
      : files.find((f) => f.path === selectedPath);
  const hunks = file ? (data.hunks.get(file.path) ?? []) : [];
  const [page, setPage] = useState(0);
  const pages = Math.ceil(files.length / 6);
  const offset = clamp(page, pages) * 6;
  function selectSource(id: number | null) {
    setTurnId(id);
    setSelectedPath(null);
    setPage(0);
  }
  useEffect(() => {
    if (turnId !== null && !turn) selectSource(null);
    else if (selectedPath && !file) setSelectedPath(null);
  }, [turn, turnId, selectedPath, file]);

  return (
    <Box
      width={Math.min(48, Math.max(28, Math.floor(columns * 0.4)))}
      flexShrink={0}
      flexDirection="column"
      borderStyle="round"
      borderColor="permission"
      overflow="hidden"
    >
      <Box justifyContent="space-between">
        <Text bold>{turn ? `Turn ${turn.turnIndex}` : "Current changes"}</Text>
        <Box onClick={onClose}>
          <Text color="error"> ✕ </Text>
        </Box>
      </Box>
      <Box>
        <Box onClick={() => selectSource(null)}>
          <Text inverse={!turn}> Current </Text>
        </Box>
        {turns.map((candidate) => (
          <Box
            key={candidate.turnIndex}
            onClick={() => selectSource(candidate.turnIndex)}
          >
            <Text inverse={candidate.turnIndex === turnId}>
              {" "}
              T{candidate.turnIndex}{" "}
            </Text>
          </Box>
        ))}
      </Box>
      {stats && (
        <Text dimColor>
          {stats.filesCount} {plural(stats.filesCount, "file")} +
          {stats.linesAdded} -{stats.linesRemoved}
        </Text>
      )}
      <Box flexDirection="column" flexShrink={0}>
        {files.slice(offset, offset + 6).map((candidate) => (
          <Box
            key={candidate.path}
            onClick={() => setSelectedPath(candidate.path)}
          >
            <Text inverse={candidate.path === file?.path} wrap="truncate-end">
              {candidate.path} +{candidate.linesAdded} -{candidate.linesRemoved}
            </Text>
          </Box>
        ))}
      </Box>
      {pages > 1 && (
        <Box justifyContent="space-between">
          <Box onClick={() => setPage(clamp(page - 1, pages))}>
            <Text>‹ Prev</Text>
          </Box>
          <Text>
            {offset / 6 + 1}/{pages}
          </Text>
          <Box onClick={() => setPage(clamp(page + 1, pages))}>
            <Text>Next ›</Text>
          </Box>
        </Box>
      )}
      {file ? (
        <>
          <ScrollBox
            key={String(turnId) + file.path}
            flexGrow={1}
            flexDirection="column"
          >
            <DiffDetailView
              filePath={file.path}
              hunks={hunks}
              isLargeFile={file.isLargeFile}
              isBinary={file.isBinary}
              isTruncated={file.isTruncated}
              isUntracked={file.isUntracked}
            />
          </ScrollBox>
          {!turn && (
            <Box
              onClick={() => onAttach(formatDiffForPrompt(file.path, hunks))}
            >
              <Text color="permission"> Ask about {file.path} </Text>
            </Box>
          )}
        </>
      ) : (
        <Text dimColor>
          {git.loading ? "Loading diff…" : "Working tree is clean"}
        </Text>
      )}
    </Box>
  );
}
