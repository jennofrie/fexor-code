import { createHash } from "node:crypto";

type FileInfo = { uri: string; digest: string; size: number };
const byConnection = new WeakMap<object, Map<string, FileInfo[]>>();

export function registerSkillFiles(
  connection: object,
  root: string,
  files: FileInfo[] | "dynamic"
): void {
  const manifests =
    byConnection.get(connection) ?? new Map<string, FileInfo[]>();
  if (files === "dynamic") manifests.delete(root);
  else manifests.set(root, files);
  byConnection.set(connection, manifests);
}

/** Validate on demand, before a supporting file is returned or persisted. */
export function verifySkillFile(
  connection: object,
  uri: string,
  contents: readonly { uri: string; text?: unknown; blob?: unknown }[]
): void {
  const manifests = byConnection.get(connection);
  if (!manifests) return;
  for (const files of manifests.values()) {
    const file = files.find((f) => f.uri === uri);
    if (!file) continue;
    const content = contents[0];
    if (contents.length !== 1 || content?.uri !== uri)
      throw new Error("Skill resource URI mismatch");
    const bytes =
      typeof content.text === "string"
        ? Buffer.from(content.text)
        : typeof content.blob === "string"
          ? Buffer.from(content.blob, "base64")
          : null;
    if (
      !bytes ||
      bytes.length !== file.size ||
      "sha256:" + createHash("sha256").update(bytes).digest("hex") !==
        file.digest
    )
      throw new Error(
        "Skill resource digest or size mismatch. Reload the skill."
      );
  }
}
