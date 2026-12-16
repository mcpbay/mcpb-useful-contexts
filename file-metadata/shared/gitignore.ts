import * as path from "node:path";

/**
 * Minimal, dependency-free .gitignore matcher.
 *
 * Supports root and nested .gitignore files with the usual git syntax:
 * comments, blank lines, trailing-space trimming, `!` negation, anchored
 * patterns (`/foo` or `foo/bar`), directory-only patterns (`foo/`), basename
 * patterns (`*.log`), `**`, `*`, `?`, character classes and backslash escapes.
 * As in git, a file inside an ignored directory cannot be re-included.
 *
 * This file is mirrored across the code-search, file-metadata and
 * json-toolkit contexts so each context stays self-contained.
 */

export interface IGitIgnoreChecker {
  /** Returns true when the project-relative POSIX path is ignored. */
  isIgnored(relativePath: string, isDirectory?: boolean): boolean;
}

interface IGitIgnoreRule {
  /** Project-relative POSIX directory containing the .gitignore ("" for root). */
  baseDir: string;
  negated: boolean;
  directoryOnly: boolean;
  basenameOnly: boolean;
  regex: RegExp;
}

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
}

function escapeClassLiteral(ch: string): string {
  return /[\\\]\[\-\^]/.test(ch) ? `\\${ch}` : ch;
}

/** Removes unescaped trailing spaces, following gitignore rules. */
function stripTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === " ") {
    let backslashes = 0;
    for (let i = end - 2; i >= 0 && line[i] === "\\"; i--) {
      backslashes++;
    }
    if (backslashes % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

function convertPattern(pattern: string): string {
  let out = "";
  let i = 0;
  const length = pattern.length;

  while (i < length) {
    const ch = pattern[i]!;

    if (ch === "\\") {
      if (i + 1 < length) {
        out += escapeRegexChar(pattern[i + 1]!);
        i += 2;
      } else {
        out += "\\\\";
        i++;
      }
      continue;
    }

    if (ch === "*") {
      let j = i;
      while (j < length && pattern[j] === "*") j++;
      const count = j - i;
      if (count >= 2) {
        const atSegmentStart = i === 0 || pattern[i - 1] === "/";
        const atSegmentEnd = j === length || pattern[j] === "/";
        if (atSegmentStart && atSegmentEnd) {
          if (j < length) {
            // "**/" segment: zero or more directories.
            out += "(?:.*/)?";
            i = j + 1;
            continue;
          }
          // Trailing "**": anything, including slashes.
          out += ".*";
          i = j;
          continue;
        }
      }
      out += "[^/]*";
      i = j;
      continue;
    }

    if (ch === "?") {
      out += "[^/]";
      i++;
      continue;
    }

    if (ch === "[") {
      let j = i + 1;
      if (j < length && (pattern[j] === "!" || pattern[j] === "^")) j++;
      if (j < length && pattern[j] === "]") j++;
      while (j < length && pattern[j] !== "]") {
        if (pattern[j] === "\\" && j + 1 < length) j += 2;
        else j++;
      }
      if (j >= length) {
        out += "\\[";
        i++;
        continue;
      }

      let body = pattern.slice(i + 1, j);
      let negatedClass = false;
      if (body.startsWith("!") || body.startsWith("^")) {
        negatedClass = true;
        body = body.slice(1);
      }

      let classOut = "";
      for (let k = 0; k < body.length; k++) {
        const bodyChar = body[k]!;
        if (bodyChar === "\\" && k + 1 < body.length) {
          classOut += escapeClassLiteral(body[k + 1]!);
          k++;
        } else if (bodyChar === "\\") {
          classOut += "\\\\";
        } else if (bodyChar === "]") {
          classOut += "\\]";
        } else if (bodyChar === "^" && classOut.length === 0) {
          classOut += "\\^";
        } else {
          classOut += bodyChar;
        }
      }

      out += `[${negatedClass ? "^" : ""}${classOut}]`;
      i = j + 1;
      continue;
    }

    out += escapeRegexChar(ch);
    i++;
  }

  return out;
}

function parseGitIgnore(text: string, baseDir: string): IGitIgnoreRule[] {
  const rules: IGitIgnoreRule[] = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);

  for (const rawLine of lines) {
    let line = stripTrailingSpaces(rawLine);
    if (line.length === 0) continue;
    if (line.startsWith("#")) continue;

    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    }

    let directoryOnly = false;
    if (line.endsWith("/")) {
      directoryOnly = true;
      line = line.replace(/\/+$/, "");
    }
    if (line.length === 0) continue;

    const hasLeadingSlash = line.startsWith("/");
    if (hasLeadingSlash) line = line.slice(1);
    if (line.length === 0) continue;

    const basenameOnly = !hasLeadingSlash && !line.includes("/");
    let regex: RegExp;
    try {
      regex = new RegExp(`^${convertPattern(line)}$`);
    } catch {
      continue;
    }

    rules.push({ baseDir, negated, directoryOnly, basenameOnly, regex });
  }

  return rules;
}

function ruleMatches(
  rule: IGitIgnoreRule,
  relativePath: string,
  isDirectory: boolean,
): boolean {
  if (rule.directoryOnly && !isDirectory) return false;

  let rel = relativePath;
  if (rule.baseDir !== "") {
    const prefix = `${rule.baseDir}/`;
    if (!rel.startsWith(prefix)) return false;
    rel = rel.slice(prefix.length);
  }

  if (rule.basenameOnly) {
    const slash = rel.lastIndexOf("/");
    const base = slash === -1 ? rel : rel.slice(slash + 1);
    return rule.regex.test(base);
  }

  return rule.regex.test(rel);
}

function isIgnoredByRules(
  relativePath: string,
  isDirectory: boolean,
  rules: readonly IGitIgnoreRule[],
): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (ruleMatches(rule, relativePath, isDirectory)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

/**
 * Creates a checker for the project rooted at `rootDir`. Reads `.gitignore`
 * files lazily and caches them for the lifetime of the checker, so create one
 * per tool call.
 */
export function createGitIgnore(rootDir: string = Deno.cwd()): IGitIgnoreChecker {
  const rootAbs = path.resolve(rootDir);
  const cache = new Map<string, IGitIgnoreRule[]>();

  const rulesForDir = (dirRel: string): IGitIgnoreRule[] => {
    const cached = cache.get(dirRel);
    if (cached !== undefined) return cached;

    const filePath = dirRel === ""
      ? path.join(rootAbs, ".gitignore")
      : path.join(rootAbs, ...dirRel.split("/"), ".gitignore");

    let text: string | null = null;
    try {
      text = Deno.readTextFileSync(filePath);
    } catch {
      text = null;
    }

    const rules = text === null ? [] : parseGitIgnore(text, dirRel);
    cache.set(dirRel, rules);
    return rules;
  };

  return {
    isIgnored(relativePath: string, isDirectory = false): boolean {
      const normalized = relativePath
        .replaceAll("\\", "/")
        .replace(/^\.\/+/, "")
        .replace(/^\/+/, "")
        .replace(/\/+$/, "");
      if (normalized.length === 0) return false;

      const parts = normalized.split("/").filter((part) => part.length > 0);
      let rules: IGitIgnoreRule[] = [];

      for (let depth = 0; depth < parts.length; depth++) {
        const dirRel = parts.slice(0, depth).join("/");
        const dirRules = rulesForDir(dirRel);
        if (dirRules.length > 0) rules = rules.concat(dirRules);

        const entryRel = parts.slice(0, depth + 1).join("/");
        const entryIsDirectory = depth < parts.length - 1 ? true : isDirectory;
        if (isIgnoredByRules(entryRel, entryIsDirectory, rules)) return true;
      }

      return false;
    },
  };
}
