import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LIMITS,
  LOCK_DIR_NAME,
  STORE_FILENAME,
  TEMP_FILE_PREFIX,
} from "./constants.ts";
import { ToolError } from "./result.ts";

export interface IResolvedProjectPath {
  /** Canonical POSIX path relative to the project root (used as store key). */
  relativePath: string;
  /** Absolute filesystem path of the target. */
  absolutePath: string;
}

function toPosix(value: string): string {
  return value.replaceAll("\\", "/");
}

function isOutsideRelative(relative: string): boolean {
  return (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
}

/**
 * Resolves a user supplied path against the project root.
 *
 * - Accepts project-relative paths, absolute paths inside the project and file:// URIs.
 * - Resolves symlinks of existing targets and rejects any target that escapes the project.
 * - Returns the canonical project-relative POSIX path used as key in the store.
 */
export function resolveProjectPath(
  input: string,
  rootDir: string = Deno.cwd(),
): IResolvedProjectPath {
  if (typeof input !== "string") {
    throw new ToolError("INVALID_PATH", "The path must be a string.");
  }

  let raw = input.trim();

  if (raw.length === 0) {
    throw new ToolError("INVALID_PATH", "The path is empty.");
  }

  if (raw.length > LIMITS.PATH_MAX_LENGTH) {
    throw new ToolError(
      "INVALID_PATH",
      `The path is too long (${raw.length} characters; maximum is ${LIMITS.PATH_MAX_LENGTH}).`,
    );
  }

  if (raw.includes("\0")) {
    throw new ToolError("INVALID_PATH", "The path contains a null byte.");
  }

  if (raw.toLowerCase().startsWith("file://")) {
    try {
      raw = fileURLToPath(raw);
    } catch {
      throw new ToolError("INVALID_PATH", `Invalid file:// URI: "${input}".`);
    }
  }

  const rootAbs = path.resolve(rootDir);
  let realRoot = rootAbs;

  try {
    realRoot = Deno.realPathSync(rootAbs);
  } catch {
    // The project root should always exist; fall back to the lexical path.
  }

  const candidate = path.isAbsolute(raw)
    ? path.resolve(raw)
    : path.resolve(rootAbs, raw);

  const lexicalRelative = path.relative(rootAbs, candidate);

  if (lexicalRelative === "") {
    throw new ToolError(
      "INVALID_PATH",
      `The path "${input}" points to the project root directory, not to a file.`,
    );
  }

  if (isOutsideRelative(lexicalRelative)) {
    throw new ToolError(
      "PATH_OUTSIDE_PROJECT",
      `The path "${input}" is outside the project root. Only files inside the project can be tracked.`,
    );
  }

  let resolvedAbsolute: string | null = null;

  try {
    resolvedAbsolute = Deno.realPathSync(candidate);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) {
      throw error;
    }
  }

  if (resolvedAbsolute !== null) {
    const relativeFromRealRoot = path.relative(realRoot, resolvedAbsolute);

    if (relativeFromRealRoot === "" || isOutsideRelative(relativeFromRealRoot)) {
      throw new ToolError(
        "PATH_OUTSIDE_PROJECT",
        `The path "${input}" resolves (via symlink) outside the project root.`,
      );
    }

    return {
      relativePath: toPosix(relativeFromRealRoot),
      absolutePath: resolvedAbsolute,
    };
  }

  return {
    relativePath: toPosix(lexicalRelative),
    absolutePath: candidate,
  };
}

export function assertNotReservedPath(relativePath: string): void {
  const lower = relativePath.toLowerCase();
  const segments = lower.split("/");
  const base = segments[segments.length - 1] ?? "";

  if (lower === STORE_FILENAME.toLowerCase()) {
    throw new ToolError(
      "RESERVED_PATH",
      `"${relativePath}" is the metadata store itself and cannot be tracked.`,
      {
        hint: `"${STORE_FILENAME}" is reserved for the file metadata system.`,
      },
    );
  }

  if (segments.includes(LOCK_DIR_NAME.toLowerCase())) {
    throw new ToolError(
      "RESERVED_PATH",
      `"${relativePath}" is inside the metadata lock directory and cannot be tracked.`,
    );
  }

  if (base.startsWith(TEMP_FILE_PREFIX.toLowerCase())) {
    throw new ToolError(
      "RESERVED_PATH",
      `"${relativePath}" looks like a transient metadata store file and cannot be tracked.`,
    );
  }
}

export function toAbsoluteFromRelative(
  rootDir: string,
  relativePath: string,
): string {
  return path.join(path.resolve(rootDir), ...relativePath.split("/"));
}

/**
 * Normalizes a pathPrefix filter for search: forward slashes, no leading "./" or "/",
 * no trailing "/".
 */
export function normalizePathPrefix(rawPrefix: string): string {
  let value = rawPrefix.trim().replaceAll("\\", "/");

  while (value.startsWith("./")) {
    value = value.slice(2);
  }

  value = value.replace(/^\/+/, "").replace(/\/+$/, "");

  return value;
}
