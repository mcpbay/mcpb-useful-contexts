export type TDiffFileStatus = "added" | "modified" | "deleted" | "renamed" | "copied";

export interface IDiffHunk {
  header: string;
  lines: string[];
  linesOmitted?: number;
}

export interface IDiffFile {
  path: string;
  oldPath?: string;
  status: TDiffFileStatus;
  binary?: boolean;
  additions: number;
  deletions: number;
  hunks: IDiffHunk[];
  hunksOmitted?: number;
}

export interface IDiffSummary {
  filesChanged: number;
  filesReturned: number;
  filesOmitted: number;
  insertions: number;
  deletions: number;
}

export interface IParsedDiff {
  files: IDiffFile[];
  summary: IDiffSummary;
  truncated: boolean;
  truncatedBy?: "maxFiles" | "maxBytes";
}

export interface IParseDiffOptions {
  maxFiles: number;
  maxBytes: number;
}

interface IWorkingFile {
  status: TDiffFileStatus;
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: IDiffHunk[];
  hunksOmitted?: number;
  keep: boolean;
  oldCandidate: string | null;
  newCandidate: string | null;
  renameFrom: string | null;
  renameTo: string | null;
  headerOld: string | null;
  headerNew: string | null;
}

function unquoteGitPath(value: string): string {
  let raw = value;
  if (raw.endsWith("\t")) raw = raw.slice(0, -1);
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    const inner = raw.slice(1, -1);
    try {
      return JSON.parse(raw) as string;
    } catch {
      return inner.replaceAll('\\"', '"').replaceAll("\\\\", "\\");
    }
  }
  return raw;
}

function parsePrefixedPath(value: string, prefix: "a/" | "b/"): string | null {
  const unquoted = unquoteGitPath(value);
  if (unquoted === "/dev/null") return null;
  if (unquoted.startsWith(prefix)) return unquoted.slice(prefix.length);
  if (unquoted.startsWith("a/") || unquoted.startsWith("b/")) return unquoted.slice(2);
  return unquoted;
}

function parseBinaryPaths(line: string): { oldPath: string | null; newPath: string | null } {
  const match = /^Binary files (.*) and (.*) differ$/.exec(line);
  if (!match) return { oldPath: null, newPath: null };
  return {
    oldPath: parsePrefixedPath(match[1]!, "a/"),
    newPath: parsePrefixedPath(match[2]!, "b/"),
  };
}

function parseDiffHeaderPaths(line: string): { oldPath: string | null; newPath: string | null } {
  const rest = line.slice("diff --git ".length);
  const index = rest.lastIndexOf(" b/");
  if (index === -1) return { oldPath: null, newPath: null };
  const oldPart = rest.slice(0, index);
  const newPart = rest.slice(index + 1);
  return {
    oldPath: parsePrefixedPath(oldPart, "a/"),
    newPath: parsePrefixedPath(newPart, "b/"),
  };
}

/** Parses unified git diff output into bounded structured files and hunks. */
export function parseUnifiedDiff(
  patchText: string,
  options: IParseDiffOptions,
): IParsedDiff {
  const text = patchText.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const files: IDiffFile[] = [];
  let totalFiles = 0;
  let omitted = 0;
  let insertions = 0;
  let deletions = 0;
  let budgetUsed = 0;
  let budgetTruncated = false;
  let current: IWorkingFile | null = null;

  const finish = (): void => {
    if (!current) return;

    let path = "";
    let oldPath: string | undefined;

    if (current.renameTo !== null) {
      path = current.renameTo;
      oldPath = current.renameFrom ?? undefined;
    } else if (current.newCandidate !== null) {
      path = current.newCandidate;
      if (current.oldCandidate !== null && current.oldCandidate !== path) {
        oldPath = current.oldCandidate;
      }
    } else if (current.oldCandidate !== null) {
      path = current.oldCandidate;
    } else if (current.headerNew !== null) {
      path = current.headerNew;
      if (current.headerOld !== null && current.headerOld !== path) oldPath = current.headerOld;
    } else if (current.headerOld !== null) {
      path = current.headerOld;
    } else {
      path = "(unknown)";
    }

    insertions += current.additions;
    deletions += current.deletions;

    if (current.keep) {
      const file: IDiffFile = {
        path,
        status: current.status,
        additions: current.additions,
        deletions: current.deletions,
        hunks: current.hunks,
      };
      if (oldPath !== undefined && oldPath !== path) file.oldPath = oldPath;
      if (current.binary) file.binary = true;
      if (current.hunksOmitted !== undefined) file.hunksOmitted = current.hunksOmitted;
      files.push(file);
    } else {
      omitted++;
    }
    current = null;
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    if (line.startsWith("diff --git ")) {
      finish();
      totalFiles++;
      const header = parseDiffHeaderPaths(line);
      current = {
        status: "modified",
        binary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
        keep: totalFiles <= options.maxFiles,
        oldCandidate: null,
        newCandidate: null,
        renameFrom: null,
        renameTo: null,
        headerOld: header.oldPath,
        headerNew: header.newPath,
      };
      i++;
      continue;
    }

    if (!current) {
      i++;
      continue;
    }
    const file = current;

    if (line.startsWith("new file mode ")) {
      file.status = "added";
      i++;
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      file.status = "deleted";
      i++;
      continue;
    }
    if (line.startsWith("rename from ")) {
      file.status = "renamed";
      file.renameFrom = unquoteGitPath(line.slice("rename from ".length));
      i++;
      continue;
    }
    if (line.startsWith("rename to ")) {
      file.status = "renamed";
      file.renameTo = unquoteGitPath(line.slice("rename to ".length));
      i++;
      continue;
    }
    if (line.startsWith("copy from ")) {
      file.status = "copied";
      file.renameFrom = unquoteGitPath(line.slice("copy from ".length));
      i++;
      continue;
    }
    if (line.startsWith("copy to ")) {
      file.status = "copied";
      file.renameTo = unquoteGitPath(line.slice("copy to ".length));
      i++;
      continue;
    }
    if (line.startsWith("Binary files ")) {
      file.binary = true;
      const parsed = parseBinaryPaths(line);
      if (parsed.oldPath !== null) file.oldCandidate = parsed.oldPath;
      if (parsed.newPath !== null) file.newCandidate = parsed.newPath;
      i++;
      continue;
    }
    if (line === "GIT binary patch") {
      file.binary = true;
      i++;
      continue;
    }
    if (line.startsWith("--- ")) {
      file.oldCandidate = parsePrefixedPath(line.slice(4), "a/");
      i++;
      continue;
    }
    if (line.startsWith("+++ ")) {
      file.newCandidate = parsePrefixedPath(line.slice(4), "b/");
      i++;
      continue;
    }
    if (line.startsWith("@@ ")) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!match) {
        i++;
        continue;
      }
      let oldRemain = match[2] === undefined ? 1 : Number(match[2]);
      let newRemain = match[4] === undefined ? 1 : Number(match[4]);
      const storingHunk = file.keep && budgetUsed < options.maxBytes;
      const hunk: IDiffHunk | null = storingHunk ? { header: line, lines: [] } : null;
      let omittedLines = 0;
      i++;

      while ((oldRemain > 0 || newRemain > 0) && i < lines.length) {
        const hunkLine = lines[i]!;
        const prefix = hunkLine[0];
        if (prefix === "\\") {
          if (hunk) {
            const cost = hunkLine.length + 1;
            if (budgetUsed + cost <= options.maxBytes) {
              hunk.lines.push(hunkLine);
              budgetUsed += cost;
            } else {
              omittedLines++;
              budgetTruncated = true;
            }
          }
          i++;
          continue;
        }
        if (prefix !== "+" && prefix !== "-" && prefix !== " ") {
          break;
        }
        if (prefix === "+") {
          file.additions++;
          newRemain--;
        } else if (prefix === "-") {
          file.deletions++;
          oldRemain--;
        } else {
          oldRemain--;
          newRemain--;
        }
        if (hunk) {
          const cost = hunkLine.length + 1;
          if (budgetUsed + cost <= options.maxBytes) {
            hunk.lines.push(hunkLine);
            budgetUsed += cost;
          } else {
            omittedLines++;
            budgetTruncated = true;
          }
        }
        i++;
      }

      if (file.keep) {
        if (hunk) {
          if (omittedLines > 0) hunk.linesOmitted = omittedLines;
          file.hunks.push(hunk);
        } else {
          file.hunksOmitted = (file.hunksOmitted ?? 0) + 1;
          budgetTruncated = true;
        }
      }
      continue;
    }

    i++;
  }

  finish();

  const truncated = omitted > 0 || budgetTruncated;
  let truncatedBy: "maxFiles" | "maxBytes" | undefined;
  if (omitted > 0) truncatedBy = "maxFiles";
  else if (budgetTruncated) truncatedBy = "maxBytes";

  return {
    files,
    summary: {
      filesChanged: totalFiles,
      filesReturned: files.length,
      filesOmitted: omitted,
      insertions,
      deletions,
    },
    truncated,
    ...(truncatedBy ? { truncatedBy } : {}),
  };
}
