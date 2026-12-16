import { ToolError } from "./result.ts";

export interface IEnvEntry {
  key: string;
  value: string;
  /** 1-based line where the key starts. */
  line: number;
  /** Character offset of the key start (after an optional `export ` prefix). */
  keyStart: number;
  /** Character offset where the value token starts. */
  valueStart: number;
  /** Character offset right after the value token (before trailing spaces/comment). */
  valueEnd: number;
  exportPrefix: boolean;
}

export interface IParsedEnv {
  entries: IEnvEntry[];
  /** Last occurrence wins, matching common dotenv semantics. */
  map: Map<string, IEnvEntry>;
  duplicates: string[];
  eol: "\n" | "\r\n";
  bom: boolean;
  text: string;
}

const KEY_START = /[A-Za-z_]/;
const KEY_REST = /[A-Za-z0-9_]/;

export function isValidEnvKey(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
}

export function normalizeKey(input: unknown): string {
  if (typeof input !== "string" || !isValidEnvKey(input)) {
    throw new ToolError(
      "INVALID_KEY",
      "The key must be a valid environment variable name (letters, digits and underscores, not starting with a digit).",
    );
  }
  return input;
}

/**
 * Syntax errors never include the raw line or any value: a malformed line can
 * contain a secret. Only the line number and, when safely parsed, the key name
 * are reported.
 */
function syntaxError(line: number, reason: string, key?: string): ToolError {
  return new ToolError(
    "INVALID_ENV_SYNTAX",
    `Invalid .env syntax at line ${line}${
      key ? ` (key "${key}")` : ""
    }: ${reason}`,
    { details: { line, ...(key ? { key } : {}) } },
  );
}

function detectEol(text: string): "\n" | "\r\n" {
  const crlf = text.indexOf("\r\n");
  if (crlf === -1) return "\n";
  const lf = text.indexOf("\n");
  return lf === -1 || crlf <= lf ? "\r\n" : "\n";
}

/**
 * Parses dotenv content.
 *
 * Supported syntax:
 * - blank lines and `#` comment lines
 * - optional `export ` prefix
 * - `KEY=value`, spaces around `=` allowed
 * - unquoted values (trimmed; inline `#` preceded by whitespace starts a comment)
 * - single-quoted values (literal, may span lines)
 * - double-quoted values with escapes \\n \\r \\t \\" \\\\ \\$ (may span lines)
 * - NO variable interpolation: `${OTHER}` stays literal on purpose so a
 *   public variable can never embed a secret through expansion.
 */
export function parseEnv(text: string): IParsedEnv {
  const bom = text.charCodeAt(0) === 0xfeff;
  const n = text.length;
  let i = bom ? 1 : 0;
  let line = 1;
  const entries: IEnvEntry[] = [];

  const consumeNewline = (): boolean => {
    if (i >= n) return false;
    if (text[i] === "\r") {
      i += text[i + 1] === "\n" ? 2 : 1;
      line++;
      return true;
    }
    if (text[i] === "\n") {
      i++;
      line++;
      return true;
    }
    return false;
  };

  while (i < n) {
    while (i < n && (text[i] === " " || text[i] === "\t")) i++;
    if (i >= n) break;
    if (text[i] === "\n" || text[i] === "\r") {
      consumeNewline();
      continue;
    }
    if (text[i] === "#") {
      while (i < n && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }

    let exportPrefix = false;
    if (
      text.startsWith("export", i) &&
      (text[i + 6] === " " || text[i + 6] === "\t")
    ) {
      let k = i + 6;
      while (k < n && (text[k] === " " || text[k] === "\t")) k++;
      if (k < n && KEY_START.test(text[k]!)) {
        exportPrefix = true;
        i = k;
      }
    }

    const keyStart = i;
    if (i >= n || !KEY_START.test(text[i]!)) {
      throw syntaxError(line, "expected an environment variable name.");
    }
    i++;
    while (i < n && KEY_REST.test(text[i]!)) i++;
    const key = text.slice(keyStart, i);
    const entryLine = line;

    while (i < n && (text[i] === " " || text[i] === "\t")) i++;
    if (i >= n || text[i] !== "=") {
      throw syntaxError(
        entryLine,
        "expected '=' after the variable name.",
        key,
      );
    }
    i++;
    while (i < n && (text[i] === " " || text[i] === "\t")) i++;

    const valueStart = i;
    let valueEnd: number;
    let value = "";
    const ch = text[i];

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const quoteLine = line;
      i++;
      let decoded = "";
      let closed = false;
      while (i < n) {
        const c = text[i]!;
        if (c === quote) {
          closed = true;
          i++;
          break;
        }
        if (quote === '"' && c === "\\") {
          const next = text[i + 1];
          if (next === undefined) {
            i++;
            break;
          }
          switch (next) {
            case "n":
              decoded += "\n";
              break;
            case "r":
              decoded += "\r";
              break;
            case "t":
              decoded += "\t";
              break;
            case '"':
              decoded += '"';
              break;
            case "\\":
              decoded += "\\";
              break;
            case "$":
              decoded += "$";
              break;
            default:
              decoded += "\\" + next;
              break;
          }
          i += 2;
          continue;
        }
        if (c === "\r" || c === "\n") {
          if (c === "\r" && text[i + 1] === "\n") {
            decoded += "\n";
            i += 2;
          } else {
            decoded += c === "\r" ? "\n" : c;
            i++;
          }
          line++;
          continue;
        }
        decoded += c;
        i++;
      }
      if (!closed) {
        throw syntaxError(quoteLine, "unterminated quoted value.", key);
      }
      value = decoded;
      valueEnd = i;

      while (i < n && (text[i] === " " || text[i] === "\t")) i++;
      if (i < n && text[i] !== "\n" && text[i] !== "\r") {
        if (text[i] === "#") {
          while (i < n && text[i] !== "\n" && text[i] !== "\r") i++;
        } else {
          throw syntaxError(
            line,
            "unexpected characters after quoted value.",
            key,
          );
        }
      }
    } else {
      let end = i;
      let commentAt = -1;
      while (end < n && text[end] !== "\n" && text[end] !== "\r") {
        if (
          text[end] === "#" &&
          (end === i || text[end - 1] === " " || text[end - 1] === "\t")
        ) {
          commentAt = end;
          break;
        }
        end++;
      }
      let trimmedEnd = end;
      while (
        trimmedEnd > i &&
        (text[trimmedEnd - 1] === " " || text[trimmedEnd - 1] === "\t")
      ) {
        trimmedEnd--;
      }
      value = text.slice(valueStart, trimmedEnd);
      valueEnd = trimmedEnd;
      i = commentAt === -1 ? end : commentAt;
      if (commentAt !== -1) {
        while (i < n && text[i] !== "\n" && text[i] !== "\r") i++;
      }
    }

    entries.push({
      key,
      value,
      line: entryLine,
      keyStart,
      valueStart,
      valueEnd,
      exportPrefix,
    });
  }

  const map = new Map<string, IEnvEntry>();
  const counts = new Map<string, number>();
  for (const entry of entries) {
    map.set(entry.key, entry);
    counts.set(entry.key, (counts.get(entry.key) ?? 0) + 1);
  }
  const duplicates = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([key]) => key);

  return {
    entries,
    map,
    duplicates,
    eol: detectEol(text),
    bom,
    text,
  };
}

/** Encodes a value as a single-line dotenv value token. */
export function encodeEnvValue(value: string): string {
  if (/^[A-Za-z0-9_.\/:@%+,-]+$/.test(value)) return value;
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
  return `"${escaped}"`;
}

export function appendAssignment(
  text: string,
  eol: "\n" | "\r\n",
  key: string,
  encodedValue: string,
): string {
  let base = text;
  if (base.length > 0 && !base.endsWith("\n") && !base.endsWith("\r")) {
    base += eol;
  }
  return `${base}${key}=${encodedValue}${eol}`;
}

/** Replaces only the value token of an existing assignment, preserving everything else. */
export function replaceEntryValue(
  text: string,
  entry: IEnvEntry,
  encodedValue: string,
): string {
  return text.slice(0, entry.valueStart) + encodedValue +
    text.slice(entry.valueEnd);
}
