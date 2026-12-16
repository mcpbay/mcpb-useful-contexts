import { createHash } from "node:crypto";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createGitIgnore } from "./gitignore.ts";
import { ToolError, getErrorMessage } from "./result.ts";

export type TDataFormat = "json" | "yaml" | "xml" | "csv";

export interface IResolvedFile {
  relativePath: string;
  absolutePath: string;
}

function toPosix(value: string): string {
  return value.replaceAll("\\", "/");
}

function isOutside(relative: string): boolean {
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

function normalizeInputPath(input: unknown): string {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new ToolError("INVALID_PATH", "The file path must be a non-empty string.");
  }
  let raw = input.trim();
  if (raw.includes("\0")) {
    throw new ToolError("INVALID_PATH", "The file path contains a null byte.");
  }
  if (raw.toLowerCase().startsWith("file://")) {
    try {
      raw = fileURLToPath(raw);
    } catch {
      throw new ToolError("INVALID_PATH", `Invalid file:// URI "${input}".`);
    }
  }
  return raw;
}

function realRoot(rootDir: string): string {
  const rootAbs = path.resolve(rootDir);
  try {
    return Deno.realPathSync(rootAbs);
  } catch {
    return rootAbs;
  }
}

function relativeInside(rootAbs: string, candidate: string, input: string): string {
  const relative = path.relative(rootAbs, candidate);
  if (relative === "") {
    throw new ToolError(
      "INVALID_PATH",
      `"${input}" points to the project root, not to a file.`,
    );
  }
  if (isOutside(relative)) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${input}" is outside the project root.`,
    );
  }
  return relative;
}

function gitIgnoredError(relativePath: string): ToolError {
  return new ToolError(
    "GITIGNORED_PATH",
    `"${relativePath}" is ignored by .gitignore.`,
    {
      hint: "Files matched by .gitignore are not read or written. Edit .gitignore if this file should be accessible.",
    },
  );
}

function assertNotGitIgnored(
  rootDir: string,
  relativePath: string,
): void {
  if (createGitIgnore(rootDir).isIgnored(relativePath, false)) {
    throw gitIgnoredError(relativePath);
  }
}

function assertFinalNotSymlink(absolutePath: string, input: string): void {
  try {
    const lstat = Deno.lstatSync(absolutePath);
    if (lstat.isSymlink) {
      throw new ToolError(
        "SYMLINK_NOT_ALLOWED",
        `"${input}" is a symbolic link. For safety, json_toolkit does not read or replace symlinks.`,
        { hint: "Use the real file path inside the project instead." },
      );
    }
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return;
    throw error;
  }
}

/** Resolves a project file that must already exist as a regular file. */
export function resolveExistingFile(
  input: unknown,
  rootDir: string = Deno.cwd(),
): IResolvedFile {
  const raw = normalizeInputPath(input);
  const rootAbs = path.resolve(rootDir);
  const real = realRoot(rootAbs);
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootAbs, raw);
  const lexical = relativeInside(rootAbs, candidate, raw);
  assertFinalNotSymlink(candidate, raw);

  let realPath: string;
  try {
    realPath = Deno.realPathSync(candidate);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new ToolError("FILE_NOT_FOUND", `File "${toPosix(lexical)}" does not exist.`);
    }
    throw new ToolError("FILE_IO_ERROR", `Could not access "${raw}": ${getErrorMessage(error)}`);
  }

  const realRelative = path.relative(real, realPath);
  if (realRelative === "" || isOutside(realRelative)) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${raw}" resolves (via a directory symlink) outside the project root.`,
    );
  }

  const relativePath = toPosix(realRelative);
  assertNotGitIgnored(rootDir, relativePath);

  const stat = Deno.statSync(realPath);
  if (!stat.isFile) {
    throw new ToolError("NOT_A_FILE", `"${input}" is not a regular file.`);
  }

  return {
    relativePath,
    absolutePath: realPath,
  };
}

/**
 * Resolves a write target. Parent directories must already exist. Existing
 * files and directory components that are symlinks are rejected.
 */
export function resolveTargetFile(
  input: unknown,
  rootDir: string = Deno.cwd(),
): IResolvedFile {
  const raw = normalizeInputPath(input);
  const rootAbs = path.resolve(rootDir);
  const real = realRoot(rootAbs);
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootAbs, raw);
  const lexical = relativeInside(rootAbs, candidate, raw);

  // Walk existing components and reject symlinks anywhere along the path.
  const parts = lexical.split(path.sep);
  let cursor = rootAbs;
  for (let i = 0; i < parts.length; i++) {
    cursor = path.join(cursor, parts[i]!);
    let lstat: Deno.FileInfo;
    try {
      lstat = Deno.lstatSync(cursor);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) break;
      throw new ToolError("FILE_IO_ERROR", `Could not access "${toPosix(lexical)}": ${getErrorMessage(error)}`);
    }
    if (lstat.isSymlink) {
      throw new ToolError(
        "SYMLINK_NOT_ALLOWED",
        `"${toPosix(lexical)}" traverses or points to a symbolic link, which is not allowed for writes.`,
      );
    }
    if (i < parts.length - 1 && !lstat.isDirectory) {
      throw new ToolError(
        "NOT_A_DIRECTORY",
        `Cannot create "${toPosix(lexical)}": "${toPosix(parts.slice(0, i + 1).join("/"))}" is not a directory.`,
      );
    }
  }

  const parent = path.dirname(candidate);
  let realParent: string;
  try {
    realParent = Deno.realPathSync(parent);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new ToolError(
        "DIRECTORY_NOT_FOUND",
        `The parent directory of "${toPosix(lexical)}" does not exist.`,
        { hint: "Create the directory first or choose an outputPath in an existing directory." },
      );
    }
    throw new ToolError("FILE_IO_ERROR", `Could not access the output directory: ${getErrorMessage(error)}`);
  }
  const realRelativeParent = path.relative(real, realParent);
  if (realRelativeParent === "" ? false : isOutside(realRelativeParent)) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${raw}" resolves (via a directory symlink) outside the project root.`,
    );
  }

  try {
    const stat = Deno.statSync(candidate);
    if (stat.isDirectory) {
      throw new ToolError("NOT_A_FILE", `"${input}" is a directory, not a file.`);
    }
    if (!stat.isFile) {
      throw new ToolError("NOT_A_FILE", `"${input}" is not a regular file.`);
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }

  const relativePath = toPosix(
    path.relative(real, path.join(realParent, path.basename(candidate))),
  );
  assertNotGitIgnored(rootDir, relativePath);

  return {
    relativePath,
    absolutePath: path.join(realParent, path.basename(candidate)),
  };
}

export function fileExists(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

export function formatFromPath(filePath: string): TDataFormat | null {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".json":
      return "json";
    case ".yaml":
    case ".yml":
      return "yaml";
    case ".xml":
      return "xml";
    case ".csv":
      return "csv";
    default:
      return null;
  }
}

export function normalizeFormat(
  value: unknown,
  label = "format",
): TDataFormat {
  if (typeof value !== "string") {
    throw new ToolError("INVALID_INPUT", `${label} must be one of: json, yaml, xml, csv.`);
  }
  const format = value.toLowerCase();
  if (format === "yml") return "yaml";
  if (format === "json" || format === "yaml" || format === "xml" || format === "csv") {
    return format;
  }
  throw new ToolError(
    "INVALID_INPUT",
    `Unsupported ${label} "${value}". Expected one of: json, yaml, xml, csv.`,
  );
}

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sha256FileSync(filePath: string): string {
  const hash = createHash("sha256");
  const file = Deno.openSync(filePath, { read: true });
  try {
    const buffer = new Uint8Array(256 * 1024);
    while (true) {
      const read = file.readSync(buffer);
      if (read === null || read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    file.close();
  }
  return hash.digest("hex");
}

export function normalizeExpectedSha256(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ToolError("INVALID_INPUT", "expectedSha256 must be a 64-character hexadecimal SHA-256 digest.");
  }
  const normalized = value.trim().toLowerCase().replace(/^sha256:/, "");
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new ToolError("INVALID_INPUT", "expectedSha256 must be a 64-character hexadecimal SHA-256 digest.");
  }
  return normalized;
}

export function assertExpectedSha256(filePath: string, expected: string | undefined): void {
  if (!expected) return;
  const actual = sha256FileSync(filePath);
  if (actual !== expected) {
    throw new ToolError(
      "CONTENT_HASH_MISMATCH",
      "The source file changed since it was inspected: its SHA-256 no longer matches expectedSha256.",
      {
        details: { expected, actual },
        hint: "Re-read or validate the file, then recompute the edit against the current content.",
      },
    );
  }
}

export interface IOutputSink {
  write(chunk: Uint8Array): void;
}

export interface IWriteResult {
  bytesWritten: number;
  sha256: string;
}

/**
 * Streams output to a temporary file in the target directory and replaces the
 * target atomically. On any error the target is left untouched.
 */
export function writeAtomically(
  targetAbs: string,
  producer: (sink: IOutputSink) => void,
  options: { mode?: number } = {},
): IWriteResult {
  const dir = path.dirname(targetAbs);
  const tempPath = path.join(
    dir,
    `.${path.basename(targetAbs)}.${Deno.pid}.${crypto.randomUUID()}.tmp`,
  );
  const hash = createHash("sha256");
  let bytesWritten = 0;
  const file = Deno.openSync(tempPath, { write: true, createNew: true });
  let closed = false;

  const sink: IOutputSink = {
    write(chunk: Uint8Array) {
      if (chunk.length === 0) return;
      let offset = 0;
      while (offset < chunk.length) {
        const written = file.writeSync(chunk.subarray(offset));
        if (written === 0) throw new Error("Could not write output file.");
        offset += written;
        bytesWritten += written;
        hash.update(chunk.subarray(offset - written, offset));
      }
    },
  };

  try {
    producer(sink);
    file.syncSync();
    file.close();
    closed = true;
    if (options.mode !== undefined) {
      try {
        Deno.chmodSync(tempPath, options.mode);
      } catch {
        // Not supported on every platform/filesystem.
      }
    }
    try {
      Deno.renameSync(tempPath, targetAbs);
    } catch (firstError) {
      // Windows and some filesystems do not replace an existing target with rename.
      if (!fileExists(targetAbs)) throw firstError;
      const backupPath = path.join(
        dir,
        `.${path.basename(targetAbs)}.${Deno.pid}.${crypto.randomUUID()}.bak`,
      );
      Deno.renameSync(targetAbs, backupPath);
      try {
        Deno.renameSync(tempPath, targetAbs);
      } catch (secondError) {
        try {
          Deno.renameSync(backupPath, targetAbs);
        } catch {
          // Best effort restore; the original remains at backupPath.
        }
        throw secondError;
      }
      try {
        Deno.removeSync(backupPath);
      } catch {
        // A stale backup is harmless; the new target is already in place.
      }
    }
    return { bytesWritten, sha256: hash.digest("hex") };
  } catch (error) {
    if (!closed) {
      try {
        file.close();
      } catch {
        // ignore
      }
    }
    try {
      Deno.removeSync(tempPath);
    } catch {
      // temp file was already renamed or never created
    }
    if (error instanceof ToolError) throw error;
    // Preserve JSON syntax errors raised by streaming producers (for example
    // json_format reading an invalid source during the atomic write) so the
    // caller receives INVALID_JSON with line/column instead of WRITE_ERROR.
    if (
      typeof error === "object" && error !== null &&
      (error as { kind?: unknown }).kind === "json-syntax"
    ) {
      throw error;
    }
    throw new ToolError("WRITE_ERROR", `Could not write "${targetAbs}": ${getErrorMessage(error)}`);
  }
}

export type TOutputSegment =
  | {
    kind: "source";
    start: number;
    end: number;
    /** Optional alternate source file (used by copy/move in json_patch). */
    sourcePath?: string;
  }
  | { kind: "bytes"; data: Uint8Array };

/**
 * Streams source ranges and literal bytes into the target file. Source ranges
 * may be out of order or overlap; each one is copied independently. Ranges
 * without sourcePath refer to sourceAbs.
 */
export function writeSegmentsAtomically(
  sourceAbs: string,
  segments: readonly TOutputSegment[],
  targetAbs: string,
  options: { mode?: number } = {},
): IWriteResult {
  const validated: TOutputSegment[] = [];
  for (const segment of segments) {
    if (segment.kind === "source") {
      if (
        !Number.isInteger(segment.start) || !Number.isInteger(segment.end) ||
        segment.start < 0 || segment.end < segment.start
      ) {
        throw new ToolError("INTERNAL_ERROR", "Invalid source segment range.");
      }
    }
    validated.push(segment);
  }

  return writeAtomically(targetAbs, (sink) => {
    const files = new Map<string, { file: Deno.FsFile; size: number }>();

    const getFile = (filePath: string) => {
      let entry = files.get(filePath);
      if (!entry) {
        const file = Deno.openSync(filePath, { read: true });
        entry = { file, size: file.statSync().size };
        files.set(filePath, entry);
      }
      return entry;
    };

    try {
      getFile(sourceAbs);
      const buffer = new Uint8Array(256 * 1024);
      for (const segment of validated) {
        if (segment.kind === "bytes") {
          sink.write(segment.data);
          continue;
        }
        const filePath = segment.sourcePath ?? sourceAbs;
        const entry = getFile(filePath);
        if (segment.end > entry.size) {
          throw new ToolError(
            "FILE_CHANGED_DURING_OPERATION",
            "A source file is shorter than expected while it is being copied.",
          );
        }
        let remaining = segment.end - segment.start;
        if (remaining <= 0) continue;
        entry.file.seekSync(segment.start, Deno.SeekMode.Start);
        while (remaining > 0) {
          const toRead = Math.min(buffer.length, remaining);
          const read = entry.file.readSync(buffer.subarray(0, toRead));
          if (read === null || read === 0) {
            throw new ToolError(
              "FILE_CHANGED_DURING_OPERATION",
              "A source file became shorter while it was being copied.",
            );
          }
          sink.write(buffer.subarray(0, read));
          remaining -= read;
        }
      }
    } finally {
      // All sources close before writeAtomically renames the temp file.
      for (const entry of files.values()) {
        try {
          entry.file.close();
        } catch {
          // ignore close errors
        }
      }
    }
  }, options);
}

export interface IEdit {
  start: number;
  end: number;
  /** Replacement segments; [] deletes the range. May reference the source itself. */
  replacement: TOutputSegment[];
}

/**
 * Builds segments that apply non-overlapping [start, end) replacements to the
 * whole source. Replacements are flattened after the untouched source ranges
 * between edits.
 */
export function segmentsFromEdits(
  sourceSize: number,
  edits: readonly IEdit[],
): TOutputSegment[] {
  const sorted = edits
    .map((edit, index) => ({ edit, index }))
    .sort((a, b) => a.edit.start - b.edit.start || a.edit.end - b.edit.end || a.index - b.index)
    .map(({ edit }) => edit);
  const segments: TOutputSegment[] = [];
  let cursor = 0;
  for (const edit of sorted) {
    if (
      edit.start < 0 || edit.end < edit.start || edit.end > sourceSize ||
      !Number.isInteger(edit.start) || !Number.isInteger(edit.end)
    ) {
      throw new ToolError("INTERNAL_ERROR", "Invalid edit range.");
    }
    if (edit.start < cursor) {
      throw new ToolError("PATCH_CONFLICT", "Two edits affect the same or overlapping region.");
    }
    if (edit.start > cursor) {
      segments.push({ kind: "source", start: cursor, end: edit.start });
    }
    for (const part of edit.replacement) segments.push(part);
    cursor = edit.end;
  }
  if (cursor < sourceSize) segments.push({ kind: "source", start: cursor, end: sourceSize });
  return segments;
}

export function bytesSegment(text: string): TOutputSegment {
  return { kind: "bytes", data: new TextEncoder().encode(text) };
}
