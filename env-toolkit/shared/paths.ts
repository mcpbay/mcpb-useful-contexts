import * as path from "node:path";
import { getErrorMessage, ToolError } from "./result.ts";

export interface IEnvFile {
  relativePath: string;
  absolutePath: string;
  exists: boolean;
  mode?: number;
}

function toPosix(value: string): string {
  return value.replaceAll("\\", "/");
}

function isOutside(relative: string): boolean {
  return relative === ".." || relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative);
}

function realRoot(rootDir: string): string {
  const rootAbs = path.resolve(rootDir);
  try {
    return Deno.realPathSync(rootAbs);
  } catch {
    return rootAbs;
  }
}

/**
 * Normalizes the `file` argument: project-relative path whose basename is
 * `.env` or `.env.<suffix>`. Defaults to `.env`.
 */
export function normalizeEnvPath(input: unknown): string {
  if (input === undefined || input === null) return ".env";
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new ToolError(
      "INVALID_PATH",
      "The env file path must be a non-empty string (or omitted for .env).",
    );
  }
  const rawInput = input.trim();
  if (rawInput.includes("\0")) {
    throw new ToolError(
      "INVALID_PATH",
      "The env file path contains a null byte.",
    );
  }
  if (rawInput.toLowerCase().startsWith("file://")) {
    throw new ToolError(
      "INVALID_PATH",
      "Use a project-relative path, not a file:// URI.",
    );
  }
  const raw = rawInput.replaceAll("\\", "/");
  if (path.posix.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) {
    throw new ToolError(
      "INVALID_PATH",
      "The env file path must be relative to the project root.",
    );
  }
  if (raw.endsWith("/")) {
    throw new ToolError(
      "INVALID_PATH",
      `"${input}" points to a directory, not a file.`,
    );
  }
  const normalized = path.posix.normalize(raw);
  if (
    normalized === "." || normalized === ".." || normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${input}" is outside the project root.`,
    );
  }
  const base = path.posix.basename(normalized);
  if (!/^\.env(\..+)?$/.test(base)) {
    throw new ToolError(
      "INVALID_ENV_FILE",
      `"${input}" is not an .env file. Allowed names are ".env" or ".env.<suffix>" (for example .env.local or .env.production).`,
      { hint: "Pick a file named .env or .env.<suffix> inside the project." },
    );
  }
  return normalized;
}

/**
 * Walks existing path components from root, rejecting symlinks anywhere.
 * Returns the components that do not exist yet (if stopAtMissing is true).
 */
function walkNoSymlinks(
  rootAbs: string,
  relative: string,
  stopAtMissing: boolean,
): { existing: number; missing: number } {
  const parts = relative.split(path.sep);
  let cursor = rootAbs;
  for (let i = 0; i < parts.length; i++) {
    cursor = path.join(cursor, parts[i]!);
    let lstat: Deno.FileInfo;
    try {
      lstat = Deno.lstatSync(cursor);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) {
        if (stopAtMissing) return { existing: i, missing: parts.length - i };
        throw new ToolError(
          "FILE_IO_ERROR",
          `Could not access "${toPosix(relative)}": ${getErrorMessage(error)}`,
        );
      }
      throw new ToolError(
        "FILE_IO_ERROR",
        `Could not access "${toPosix(relative)}": ${getErrorMessage(error)}`,
      );
    }
    if (lstat.isSymlink) {
      throw new ToolError(
        "SYMLINK_NOT_ALLOWED",
        `"${
          toPosix(relative)
        }" traverses or points to a symbolic link, which is not allowed.`,
      );
    }
    if (i < parts.length - 1 && !lstat.isDirectory) {
      throw new ToolError(
        "NOT_A_DIRECTORY",
        `Cannot access "${toPosix(relative)}": "${
          toPosix(parts.slice(0, i + 1).join("/"))
        }" is not a directory.`,
      );
    }
  }
  return { existing: parts.length, missing: 0 };
}

/** Resolves an existing .env file that must already be a regular file. */
export function resolveEnvPathForRead(
  input: unknown,
  rootDir: string = Deno.cwd(),
): IEnvFile {
  const normalized = normalizeEnvPath(input);
  const rootAbs = path.resolve(rootDir);
  const real = realRoot(rootAbs);
  const candidate = path.resolve(rootAbs, normalized);
  const lexical = path.relative(rootAbs, candidate);
  if (isOutside(lexical) || lexical === "") {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${normalized}" is outside the project root.`,
    );
  }
  const { missing } = walkNoSymlinks(rootAbs, lexical, true);
  if (missing > 0) {
    throw new ToolError(
      "FILE_NOT_FOUND",
      `Env file "${toPosix(lexical)}" does not exist.`,
      {
        hint:
          "Use env_set to create it, or pass the correct file path (for example .env.local).",
      },
    );
  }

  let realPath: string;
  try {
    realPath = Deno.realPathSync(candidate);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new ToolError(
        "FILE_NOT_FOUND",
        `Env file "${toPosix(lexical)}" does not exist.`,
        {
          hint:
            "Use env_set to create it, or pass the correct file path (for example .env.local).",
        },
      );
    }
    throw new ToolError(
      "FILE_IO_ERROR",
      `Could not access "${toPosix(lexical)}": ${getErrorMessage(error)}`,
    );
  }
  const realRelative = path.relative(real, realPath);
  if (realRelative === "" || isOutside(realRelative)) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${normalized}" resolves (via a directory symlink) outside the project root.`,
    );
  }
  const stat = Deno.statSync(realPath);
  if (!stat.isFile) {
    throw new ToolError("NOT_A_FILE", `"${normalized}" is not a regular file.`);
  }
  return {
    relativePath: toPosix(path.relative(rootAbs, candidate)),
    absolutePath: realPath,
    exists: true,
    mode: stat.mode ?? undefined,
  };
}

/**
 * Resolves an .env write target. Parent directories must exist. Existing
 * files and directory components that are symlinks are rejected. The target
 * itself may not exist yet.
 */
export function resolveEnvPathForWrite(
  input: unknown,
  rootDir: string = Deno.cwd(),
): IEnvFile {
  const normalized = normalizeEnvPath(input);
  const rootAbs = path.resolve(rootDir);
  const real = realRoot(rootAbs);
  const candidate = path.resolve(rootAbs, normalized);
  const lexical = path.relative(rootAbs, candidate);
  if (isOutside(lexical) || lexical === "") {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${normalized}" is outside the project root.`,
    );
  }
  const { existing, missing } = walkNoSymlinks(rootAbs, lexical, true);
  if (missing > 0 && existing < lexical.split(path.sep).length - 1) {
    const parentRel = toPosix(path.dirname(lexical));
    throw new ToolError(
      "DIRECTORY_NOT_FOUND",
      `The parent directory "${parentRel}" does not exist.`,
      {
        hint:
          "Create the directory first or choose an env file in an existing directory.",
      },
    );
  }

  const parentAbs = path.dirname(candidate);
  let realParent: string;
  try {
    realParent = Deno.realPathSync(parentAbs);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new ToolError(
        "DIRECTORY_NOT_FOUND",
        `The parent directory of "${toPosix(lexical)}" does not exist.`,
      );
    }
    throw new ToolError(
      "FILE_IO_ERROR",
      `Could not access the output directory: ${getErrorMessage(error)}`,
    );
  }
  if (isOutside(path.relative(real, realParent))) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${normalized}" resolves (via a directory symlink) outside the project root.`,
    );
  }

  let exists = false;
  let mode: number | undefined;
  try {
    const stat = Deno.statSync(candidate);
    if (stat.isDirectory) {
      throw new ToolError(
        "NOT_A_FILE",
        `"${normalized}" is a directory, not a file.`,
      );
    }
    if (!stat.isFile) {
      throw new ToolError(
        "NOT_A_FILE",
        `"${normalized}" is not a regular file.`,
      );
    }
    exists = true;
    mode = stat.mode ?? undefined;
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }

  const absolutePath = path.join(realParent, path.basename(candidate));
  return {
    relativePath: toPosix(path.relative(real, absolutePath)),
    absolutePath,
    exists,
    mode,
  };
}

/** Resolves a working directory for env_run, confined to the project root. */
export function resolveProjectDir(
  input: unknown,
  rootDir: string = Deno.cwd(),
): { relativePath: string; absolutePath: string } {
  const rawInput = input === undefined || input === null
    ? "."
    : (typeof input === "string" ? input.trim() : "");
  if (rawInput.length === 0) {
    throw new ToolError(
      "INVALID_PATH",
      "cwd must be a non-empty string or omitted.",
    );
  }
  if (rawInput.includes("\0")) {
    throw new ToolError("INVALID_PATH", "cwd contains a null byte.");
  }
  if (rawInput.toLowerCase().startsWith("file://")) {
    throw new ToolError(
      "INVALID_PATH",
      "cwd must be a project-relative path, not a URI.",
    );
  }
  const raw = rawInput.replaceAll("\\", "/");
  if (path.posix.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) {
    throw new ToolError(
      "INVALID_PATH",
      "cwd must be relative to the project root.",
    );
  }
  const normalized = path.posix.normalize(raw);
  const rootAbs = path.resolve(rootDir);
  const real = realRoot(rootAbs);
  const candidate = path.resolve(rootAbs, normalized);
  const lexical = path.relative(rootAbs, candidate);
  if (isOutside(lexical)) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${input}" is outside the project root.`,
    );
  }
  if (lexical !== "") {
    walkNoSymlinks(rootAbs, lexical, false);
  }
  let realPath: string;
  try {
    realPath = Deno.realPathSync(candidate);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new ToolError(
        "DIRECTORY_NOT_FOUND",
        `Working directory "${toPosix(lexical)}" does not exist.`,
      );
    }
    throw new ToolError(
      "FILE_IO_ERROR",
      `Could not access working directory: ${getErrorMessage(error)}`,
    );
  }
  const realRelative = path.relative(real, realPath);
  if (isOutside(realRelative)) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${input}" resolves (via a directory symlink) outside the project root.`,
    );
  }
  const stat = Deno.statSync(realPath);
  if (!stat.isDirectory) {
    throw new ToolError("NOT_A_DIRECTORY", `"${input}" is not a directory.`);
  }
  return {
    relativePath: toPosix(path.relative(rootAbs, candidate)) || ".",
    absolutePath: realPath,
  };
}
