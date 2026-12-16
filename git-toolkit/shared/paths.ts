import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { ToolError } from "./result.ts";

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

export interface IResolvedPath {
  relativePath: string;
  absolutePath: string;
  kind: "file" | "directory";
}

/**
 * Resolves an existing path inside the project. Used by file-oriented tools
 * such as git_blame. Rejects paths outside the project and symlinks.
 */
export function resolveExistingProjectPath(
  input: unknown,
  options: { expected?: "file" | "directory" | "any" } = {},
  rootDir: string = Deno.cwd(),
): IResolvedPath {
  const raw = normalizeInputPath(input, "path");
  const rootAbs = path.resolve(rootDir);
  let realRoot = rootAbs;
  try {
    realRoot = Deno.realPathSync(rootAbs);
  } catch {
    // keep lexical root
  }
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootAbs, raw);
  const lexicalRelative = path.relative(rootAbs, candidate);

  if (lexicalRelative === "") {
    throw new ToolError("INVALID_PATH", `"${raw}" points to the project root, not a file.`);
  }
  if (isOutside(lexicalRelative)) {
    throw new ToolError("PATH_OUTSIDE_PROJECT", `"${raw}" is outside the project root.`);
  }

  let lstat: Deno.FileInfo;
  try {
    lstat = Deno.lstatSync(candidate);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new ToolError("PATH_NOT_FOUND", `Path "${toPosix(lexicalRelative)}" does not exist.`);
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
  if (relativeReal === "" || isOutside(relativeReal)) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `"${raw}" resolves (via a directory symlink) outside the project root.`,
    );
  }
  const stat = Deno.statSync(realPath);
  const kind: "file" | "directory" = stat.isDirectory ? "directory" : "file";
  if (options.expected === "file" && kind !== "file") {
    throw new ToolError("NOT_A_FILE", `"${raw}" is not a regular file.`);
  }
  if (options.expected === "directory" && kind !== "directory") {
    throw new ToolError("NOT_A_DIRECTORY", `"${raw}" is not a directory.`);
  }
  return {
    relativePath: toPosix(relativeReal),
    absolutePath: realPath,
    kind,
  };
}

/**
 * Normalizes and validates a project-relative path argument for git pathspecs.
 * Returns a POSIX path without leading "./" or trailing "/".
 */
export function normalizeGitPath(
  input: unknown,
  label = "path",
  options: { allowDot?: boolean } = {},
): string {
  if (typeof input !== "string") {
    throw new ToolError("INVALID_PATH", `${label} must be a string.`);
  }
  let raw = input.trim().replaceAll("\\", "/");
  if (raw.length === 0) {
    throw new ToolError("INVALID_PATH", `${label} must not be empty.`);
  }
  if (raw.includes("\0")) {
    throw new ToolError("INVALID_PATH", `${label} contains a null byte.`);
  }
  if (raw.startsWith("-")) {
    throw new ToolError(
      "INVALID_PATH",
      `${label} "${input}" must not start with "-".`,
      { hint: "Pass a normal project-relative path; git options are not accepted." },
    );
  }
  if (raw.startsWith(":")) {
    throw new ToolError(
      "INVALID_PATH",
      `${label} "${input}" uses git pathspec magic, which is not supported.`,
      { hint: "Use plain project-relative paths." },
    );
  }
  if (raw.startsWith("/") || /^[A-Za-z]:\//.test(raw) || path.isAbsolute(input.trim())) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `${label} "${input}" must be relative to the project root.`,
    );
  }

  const parts: string[] = [];
  for (const segment of raw.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      throw new ToolError(
        "PATH_OUTSIDE_PROJECT",
        `${label} "${input}" must not contain "..".`,
      );
    }
    parts.push(segment);
  }

  if (parts.length === 0) {
    if (options.allowDot) return ".";
    throw new ToolError("INVALID_PATH", `${label} must not point to the project root.`);
  }
  return parts.join("/");
}

export function normalizeGitPaths(
  inputs: readonly string[],
  label: string,
  options: { allowDot?: boolean } = {},
): string[] {
  const out: string[] = [];
  for (const input of inputs) {
    const normalized = normalizeGitPath(input, label, options);
    if (!out.includes(normalized)) out.push(normalized);
  }
  return out;
}
