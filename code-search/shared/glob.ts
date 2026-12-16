import { ToolError } from "./result.ts";

export interface ICompiledGlob {
  pattern: string;
  basenameOnly: boolean;
  matches(filePath: string): boolean;
}

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
}

/** Expands simple brace alternations such as "src/{a,b}.ts". */
function expandBraces(pattern: string, limit = 64): string[] {
  const start = pattern.indexOf("{");
  if (start === -1) return [pattern];
  let depth = 0;
  let end = -1;
  const commaIndexes: number[] = [];
  for (let i = start; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    } else if (ch === "," && depth === 1) {
      commaIndexes.push(i);
    }
  }
  if (end === -1) return [pattern];

  const prefix = pattern.slice(0, start);
  const inner = pattern.slice(start + 1, end);
  const suffix = pattern.slice(end + 1);

  const alternatives: string[] = [];
  let partStart = 0;
  for (const comma of commaIndexes) {
    alternatives.push(inner.slice(partStart, comma));
    partStart = comma + 1;
  }
  alternatives.push(inner.slice(partStart));

  const expanded: string[] = [];
  for (const alt of alternatives) {
    for (const rest of expandBraces(prefix + alt + suffix, limit)) {
      expanded.push(rest);
      if (expanded.length >= limit) return expanded;
    }
  }
  return expanded;
}

function convertCore(pattern: string): string {
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 3;
        } else {
          out += ".*";
          i += 2;
        }
      } else {
        out += "[^/]*";
        i += 1;
      }
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      i += 1;
      continue;
    }
    if (ch === "[") {
      const close = pattern.indexOf("]", i + 1);
      if (close === -1) {
        out += "\\[";
        i += 1;
        continue;
      }
      let body = pattern.slice(i + 1, close);
      if (body.length === 0) {
        out += "\\[\\]";
        i = close + 1;
        continue;
      }
      if (body.startsWith("!") || body.startsWith("^")) {
        body = `^${body.slice(1)}`;
      }
      out += `[${body.replace(/\\/g, "\\\\")}]`;
      i = close + 1;
      continue;
    }
    out += escapeRegexChar(ch);
    i += 1;
  }
  return out;
}

function normalizePattern(raw: string): string {
  let value = raw.trim().replaceAll("\\", "/");
  while (value.startsWith("./")) value = value.slice(2);
  value = value.replace(/^\/+/, "");
  if (value.endsWith("/")) value = `${value}**`;
  return value;
}

export function compileGlob(rawPattern: string): ICompiledGlob {
  const pattern = normalizePattern(rawPattern);
  if (pattern.length === 0) {
    throw new ToolError("INVALID_INPUT", "Glob patterns must not be empty.");
  }
  const basenameOnly = !pattern.includes("/");
  const alternatives = expandBraces(pattern);
  const sources = alternatives.map((alt) => convertCore(alt));
  const regex = new RegExp(`^(?:${sources.map((s) => `(?:${s})`).join("|")})$`);
  return {
    pattern: rawPattern,
    basenameOnly,
    matches(filePath: string): boolean {
      const normalized = filePath.replaceAll("\\", "/");
      const target = basenameOnly
        ? normalized.slice(normalized.lastIndexOf("/") + 1)
        : normalized;
      return regex.test(target);
    },
  };
}

export function compileGlobList(
  rawPatterns: readonly string[] | undefined,
  label: string,
): ICompiledGlob[] {
  if (rawPatterns === undefined) return [];
  return rawPatterns.map((pattern) => {
    if (typeof pattern !== "string" || pattern.trim().length === 0) {
      throw new ToolError("INVALID_INPUT", `${label} patterns must be non-empty strings.`);
    }
    try {
      return compileGlob(pattern);
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError("INVALID_INPUT", `Invalid glob pattern "${pattern}" in ${label}.`);
    }
  });
}

/** Directory names ignored anywhere unless useDefaultExcludes is false. */
export const DEFAULT_IGNORED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "context_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  "target",
  "vendor",
]);
