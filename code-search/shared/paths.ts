import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { ToolError } from "./result.ts";

export interface IResolvedPath {
  /** Canonical POSIX path relative to the project root. Empty string means the root itself. */
  relativePath: string;
  absolutePath: string;
  kind: "file" | "directory";
}

export interface IResolveOptions {
  /** Allow resolving the project root itself (used for directory scopes). Default false. */
  allowRoot?: boolean;
  /** Expected kind of the target; throws NOT_A_FILE / NOT_A_DIRECTORY on mismatch. */
  expected?: "file" | "directory" | "any";
}

function toPosix(value: string): string {
  return value.replaceAll("\\", "/");
}

function isOutside(relative: string): boolean {
  return relative === ".." || relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative);
}

function normalizeInputPath(input: unknown, label: string): string {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new ToolError("INVALID_PATH", `The ${label} must be a non-empty string.`);
  }
  let raw = input.trim();
  if (raw.includes("\0")) {
    throw new ToolError("INVALID_PATH", `The ${label} contains a null byte.`);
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

/**
 * Resolves an existing path inside the project. Rejects paths outside the
 * project (lexically or through symlinks) and final symlinks.
 */
export function resolveExistingPath(
  input: unknown,
  options: IResolveOptions = {},
  rootDir: string = Deno.cwd(),
  label = "path",
): IResolvedPath {
  const raw = normalizeInputPath(input, label);
  const rootAbs = path.resolve(rootDir);
  let realRoot = rootAbs;
  try {
    realRoot = Deno.realPathSync(rootAbs);
  } catch {
    // The project root should exist; keep the lexical root as fallback.
  }

  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootAbs, raw);
  const lexicalRelative = path.relative(rootAbs, candidate);

  if (lexicalRelative === "" && !options.allowRoot) {
    throw new ToolError(
      "INVALID_PATH",
      `"${String(input)}" points to the project root, not to a file.`,
    );
  }
  if (lexicalRelative !== "" && isOutside(lexicalRelative)) {
    throw new ToolError("PATH_OUTSIDE_PROJECT", `"${raw}" is outside the project root.`);
  }

  let lstat: Deno.FileInfo;
  try {
    lstat = Deno.lstatSync(candidate);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new ToolError(
        "PATH_NOT_FOUND",
        `Path "${toPosix(lexicalRelative || raw)}" does not exist.`,
      );
    }
    throw new ToolError("FILE_IO_ERROR", `Could not access "${raw}": ${String(error)}`);
  }

  if (lstat.isSymlink) {
    throw new ToolError(
      "SYMLINK_NOT_ALLOWED",
      `"${raw}" is a symbolic link, which is not followed for safety.`,
      { hint: "Use the real path inside the project instead." },
    );
  }

  let realPath: string;
  try {
    realPath = Deno.realPathSync(candidate);
  } catch (error) {
    throw new ToolError("FILE_IO_ERROR", `Could not access "${raw}": ${String(error)}`);
  }

  const relativeReal = path.relative(realRoot, realPath);
  if (relativeReal !== "" && isOutside(relativeReal)) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${raw}" resolves (via a directory symlink) outside the project root.`,
    );
  }

  const stat = Deno.statSync(realPath);
  if (!stat.isDirectory && !stat.isFile) {
    throw new ToolError("NOT_A_FILE", `"${raw}" is not a regular file or directory.`);
  }
  const kind: "file" | "directory" = stat.isDirectory ? "directory" : "file";

  if (options.expected === "file" && kind !== "file") {
    throw new ToolError("NOT_A_FILE", `"${raw}" is not a regular file.`);
  }
  if (options.expected === "directory" && kind !== "directory") {
    throw new ToolError("NOT_A_DIRECTORY", `"${raw}" is not a directory.`);
  }

  return {
    relativePath: toPosix(relativeReal === "" ? "" : relativeReal),
    absolutePath: realPath,
    kind,
  };
}

export function toPosixPath(value: string): string {
  return value.replaceAll("\\", "/");
}

/** Joins a project-relative POSIX path to an absolute root. */
export function projectAbsolute(rootAbs: string, relativePath: string): string {
  if (relativePath === "") return rootAbs;
  return path.join(rootAbs, ...relativePath.split("/"));
}
