import { clamp, turnData, formatDiffForPrompt } from "./diffModel.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { useModalOrTerminalSize } from "../../context/modalContext.js";
import { useRegisterOverlay } from "../../context/overlayContext.js";
import { useDiffData } from "../../hooks/useDiffData.js";
import { useTerminalSize } from "../../hooks/useTerminalSize.js";
import { useTurnDiffs } from "../../hooks/useTurnDiffs.js";
import { Box, Text } from "../../ink.js";
import ScrollBox, {
  type ScrollBoxHandle,
} from "../../ink/components/ScrollBox.js";
import { useKeybindings } from "../../keybindings/useKeybinding.js";
import { useShortcutDisplay } from "../../keybindings/useShortcutDisplay.js";
import type { LocalJSXCommandOnDone } from "../../types/command.js";
import { plural } from "../../utils/stringUtils.js";
import { Byline } from "../design-system/Byline.js";
import { Dialog } from "../design-system/Dialog.js";
import { DiffDetailView } from "./DiffDetailView.js";
import { DiffFileList } from "./DiffFileList.js";

type Props = {
  messages: Parameters<typeof useTurnDiffs>[0];
  onDone: LocalJSXCommandOnDone;
};

export function DiffDialog({ messages, onDone }: Props) {
  useRegisterOverlay("diff-dialog", true);
  const git = useDiffData(2000);
  const turns = useTurnDiffs(messages);
  const { rows, columns } = useModalOrTerminalSize(useTerminalSize());
  const scroll = useRef<ScrollBoxHandle | null>(null);
  // A new edit can put a more recent turn at the front of the list.
  const [turnId, setTurnId] = useState<number | null>(null);
  const source = turns.findIndex((t) => t.turnIndex === turnId) + 1;
  const turn = turns[source - 1];
  const [pending, setPending] = useState<number | null>(null);
  const picking = pending !== null && turns.length > 0;
  const cursor = picking ? clamp(pending, turns.length + 1) : source;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [detail, setDetail] = useState(false);
  const [askFocused, setAskFocused] = useState(false);
  const data = useMemo(() => (turn ? turnData(turn) : git), [git, turn, turns]);
  const { files, stats } = data;
  const selected = selectedPath === null ? 0 : files.findIndex(f => f.path === selectedPath);
  const stale = selected < 0 || (turnId !== null && !turn);
  const file = stale ? undefined : files[selected];
  const viewing = Boolean(detail && file);
  useEffect(() => {
    if (!stale) return;
    if (!turn) setTurnId(null);
    setSelectedPath(null);
    setDetail(false);
    setAskFocused(false);
    setPending(null);
  }, [stale, turn]);
  const pickerKey = useShortcutDisplay("diff:pickSource", "DiffDialog", "Tab");
  const dismiss = useShortcutDisplay("diff:dismiss", "DiffDialog", "Esc");
  const height = Math.max(1, rows - (columns < 64 ? 12 : 10));
  const visible = Math.max(1, Math.floor((columns - 22) / 9));
  const first = Math.max(
    0,
    Math.min(cursor - Math.floor(visible / 2), turns.length + 1 - visible)
  );
  const last = Math.min(first + visible, turns.length + 1);

  function choose(next: number) {
    const target = clamp(next, turns.length + 1);
    if (source !== target) {
      setTurnId(turns[target - 1]?.turnIndex ?? null);
      setSelectedPath(null);
      setDetail(false);
      setAskFocused(false);
    }
    setPending(null);
  }
  function back() {
    if (askFocused) setAskFocused(false);
    else if (picking) setPending(null);
    else if (viewing) setDetail(false);
    else onDone("Diff dialog dismissed", { display: "system" });
  }
  function move(direction: number, page = false) {
    if (picking) {
      setPending((prev) =>
        clamp(
          (prev ?? source) + direction * (page ? visible : 1),
          turns.length + 1
        )
      );
    } else if (viewing) {
      const viewport = scroll.current;
      if (!viewport) return;
      const step = page
        ? Math.max(1, (viewport.getViewportHeight() || height) - 1)
        : 1;
      viewport.scrollBy(direction * step);
    } else {
      const i = clamp(selected + direction * (page ? 5 : 1), files.length);
      setSelectedPath(files[i]?.path ?? null);
    }
  }
  useKeybindings(
    {
      "diff:dismiss": back,
      "diff:back": () => {
        if (picking || viewing) back();
      },
      "diff:pickSource": () => {
        if (viewing && !turn && !askFocused) {
          setAskFocused(true);
          return;
        }
        if (askFocused) setAskFocused(false);
        if (turns.length) setPending(picking ? null : source);
      },
      "diff:previousSource": () => {
        if (picking) move(-1);
        else if (viewing) back();
        else choose(source - 1);
      },
      "diff:nextSource": () => {
        if (picking) move(1);
        else if (!viewing) choose(source + 1);
      },
      "diff:previousFile": () => move(-1),
      "diff:nextFile": () => move(1),
      "diff:pageUp": () => move(-1, true),
      "diff:pageDown": () => move(1, true),
      "diff:viewDetails": () => {
        if (picking) choose(cursor);
        else if (askFocused && file && !turn) {
          onDone(undefined, {
            nextInput: formatDiffForPrompt(
              file.path,
              data.hunks.get(file.path) ?? []
            ),
            submitNextInput: false,
          });
          setAskFocused(false);
        } else if (file) {
          setAskFocused(false);
          setSelectedPath(file.path);
          setDetail(true);
        }
      },
    },
    { context: "DiffDialog" }
  );

  const empty = data.loading
    ? "Loading diff…"
    : turn
      ? "No file changes in this turn"
      : stats?.filesCount
        ? "Too many files to display details"
        : "Working tree is clean";
  const sourceHint = turns.length > 0 && (
    <Text>
      {pickerKey} {viewing && !turn ? "ask/source" : "source"}
    </Text>
  );
  const title = turn ? "Turn " + turn.turnIndex : "Uncommitted changes";
  return (
    <Dialog
      color="background"
      onCancel={back}
      title={
        <Text wrap="truncate-end">
          {title}
          <Text dimColor>
            {turn ? "  " + turn.userPromptPreview : "  (git diff HEAD)"}
          </Text>
        </Text>
      }
      inputGuide={(exit) =>
        exit.pending ? (
          <Text>Press {exit.keyName} again to exit</Text>
        ) : picking ? (
          <Byline>
            <Text>↑/↓ source</Text>
            <Text>Enter choose</Text>
            <Text>{dismiss} cancel</Text>
          </Byline>
        ) : viewing ? (
          <Byline>
            <Text>↑/↓ scroll</Text>
            <Text>PgUp/PgDn page</Text>
            {!turn && (
              <Text inverse={askFocused}>
                {askFocused ? "Enter attach" : "Tab ask"}
              </Text>
            )}
            {sourceHint}
            <Text>{dismiss} back</Text>
          </Byline>
        ) : (
          <Byline>
            {sourceHint}
            <Text>↑/↓ select</Text>
            <Text>Enter view</Text>
            <Text>{dismiss} close</Text>
          </Byline>
        )
      }
    >
      {turns.length > 0 && (
        <Box>
          <Text dimColor={!picking}>Source {first > 0 ? "‹ " : "  "}</Text>
          {Array.from({ length: last - first }, (_, offset) => {
            const i = first + offset;
            return (
              <Text
                key={i}
                inverse={picking && i === cursor}
                bold={i === cursor}
                dimColor={i !== cursor}
              >
                {i === 0 ? " Current " : " T" + turns[i - 1]!.turnIndex + " "}
              </Text>
            );
          })}
          {last <= turns.length && <Text dimColor> ›</Text>}
        </Box>
      )}
      {stats && (
        <Text dimColor wrap="truncate-end">
          {stats.filesCount} {plural(stats.filesCount, "file")} changed
          {stats.linesAdded > 0 && (
            <Text color="diffAddedWord"> +{stats.linesAdded}</Text>
          )}
          {stats.linesRemoved > 0 && (
            <Text color="diffRemovedWord"> -{stats.linesRemoved}</Text>
          )}
          {viewing && file && <Text bold> {file.path}</Text>}
        </Text>
      )}
      <Box marginTop={1} flexDirection="column">
        {!file ? (
          <Text dimColor>{empty}</Text>
        ) : !viewing ? (
          <DiffFileList files={files} selectedIndex={selected} />
        ) : (
          <ScrollBox
            key={source + ":" + file.path}
            ref={scroll}
            maxHeight={height}
            flexDirection="column"
          >
            <DiffDetailView
              filePath={file.path}
              hunks={data.hunks.get(file.path) ?? []}
              isLargeFile={file.isLargeFile}
              isBinary={file.isBinary}
              isTruncated={file.isTruncated}
              isUntracked={file.isUntracked}
            />
          </ScrollBox>
        )}
      </Box>
    </Dialog>
  );
}
