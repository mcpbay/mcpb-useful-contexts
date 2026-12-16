import { ToolError } from "./result.ts";

/** A decoded path segment. Array indices are represented as decimal strings. */
export type TPath = string[];

export function escapePointerSegment(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

export function unescapePointerSegment(segment: string): string {
  return segment.replaceAll("~1", "/").replaceAll("~0", "~");
}

/** Canonical output form: RFC 6901 JSON Pointer. Root is the empty string. */
export function formatPointer(segments: readonly (string | number)[]): string {
  if (segments.length === 0) return "";
  return segments.map((s) => `/${escapePointerSegment(String(s))}`).join("");
}

/** Human-friendly dotted form. Only use for display; keys may contain dots. */
export function formatDotPath(segments: readonly (string | number)[]): string {
  if (segments.length === 0) return "$";
  return segments.map((s) => {
    const text = String(s);
    if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(text)) return text;
    return `[${JSON.stringify(text)}]`;
  }).join(".").replaceAll(".[", "[");
}

export function pathsEqual(a: TPath, b: TPath): boolean {
  return a.length === b.length && a.every((segment, i) => segment === b[i]);
}

export function isPathPrefix(prefix: TPath, path: TPath): boolean {
  return prefix.length <= path.length &&
    prefix.every((segment, i) => segment === path[i]);
}

export function parsePointer(pointer: string): TPath {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) {
    throw new ToolError(
      "INVALID_PATH",
      `Invalid JSON Pointer "${pointer}": it must be empty or start with "/".`,
    );
  }
  const raw = pointer.slice(1).split("/");
  return raw.map((part) => {
    if (/~(?![01])/.test(part)) {
      throw new ToolError(
        "INVALID_PATH",
        `Invalid JSON Pointer "${pointer}": "~" must be followed by 0 or 1.`,
      );
    }
    return unescapePointerSegment(part);
  });
}

function parseDotPath(input: string): TPath {
  if (input === "" || input === "$") return [];
  const segments: string[] = [];
  let current = "";
  let escaped = false;

  for (const char of input) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === ".") {
      if (current.length === 0) {
        throw new ToolError(
          "INVALID_PATH",
          `Invalid dotted path "${input}": empty segments are not allowed. Use a JSON Pointer or an array of segments for empty keys or keys containing dots.`,
        );
      }
      segments.push(current);
      current = "";
      continue;
    }
    current += char;
  }

  if (escaped) {
    throw new ToolError(
      "INVALID_PATH",
      `Invalid dotted path "${input}": it ends with an escape character.`,
    );
  }
  if (current.length === 0) {
    throw new ToolError(
      "INVALID_PATH",
      `Invalid dotted path "${input}": empty segments are not allowed.`,
    );
  }
  segments.push(current);
  return segments;
}

/**
 * Accepts:
 * - JSON Pointer: "/foo/bar/1" (canonical, root is "")
 * - Dotted shorthand: "foo.bar.1" (root is "" or "$"; escape "." as "\\.")
 * - Array of segments: ["foo", "bar", 1] (unambiguous for any key)
 */
export function parsePath(input: unknown, label = "path"): TPath {
  if (Array.isArray(input)) {
    return input.map((segment, index) => {
      if (typeof segment === "string") return segment;
      if (typeof segment === "number" && Number.isInteger(segment) && segment >= 0) {
        return String(segment);
      }
      throw new ToolError(
        "INVALID_PATH",
        `${label}[${index}] must be a string or a non-negative integer.`,
      );
    });
  }
  if (typeof input !== "string") {
    throw new ToolError(
      "INVALID_PATH",
      `${label} must be a JSON Pointer, a dotted path string, or an array of segments.`,
    );
  }
  if (input === "" || input === "$") return [];
  if (input.startsWith("/")) return parsePointer(input);
  return parseDotPath(input);
}

/** Converts a path to a pointer without going through another parse. */
export function toPointer(path: readonly (string | number)[]): string {
  return formatPointer(path);
}

/** Normalizes a path segment used to address an array. */
export function parseArrayIndexSegment(segment: string): number | null {
  if (!/^(0|[1-9][0-9]*)$/.test(segment)) return null;
  const index = Number(segment);
  return Number.isSafeInteger(index) ? index : null;
}
