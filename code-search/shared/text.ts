import * as path from "node:path";
import { createGitIgnore } from "./gitignore.ts";
import { type ICompiledGlob, DEFAULT_IGNORED_DIRS } from "./glob.ts";

export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Splits text into lines, treating CRLF, LF and CR as line breaks. */
export function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function clipLine(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/** Leading bytes inspected for NUL characters when detecting binary files. */
export function looksBinary(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

export interface ICollectFilesOptions {
  include: readonly ICompiledGlob[];
  exclude: readonly ICompiledGlob[];
  useDefaultExcludes: boolean;
}

/**
 * Collects project files under the scope as sorted project-relative POSIX
 * paths. Symlinks and files/directories matched by project .gitignore rules
 * are ignored. include/exclude globs match the project-relative path.
 */
export function collectProjectFiles(
  scopeAbs: string,
  scopeRel: string,
  options: ICollectFilesOptions,
): string[] {
  const files: string[] = [];
  const include = options.include;
  const exclude = options.exclude;
  const gitignore = createGitIgnore();

  const allowed = (relPath: string): boolean => {
    if (include.length > 0 && !include.some((glob) => glob.matches(relPath))) {
      return false;
    }
    if (exclude.some((glob) => glob.matches(relPath))) return false;
    return true;
  };

  const visit = (absDir: string, relDir: string): void => {
    let entries: Deno.DirEntry[];
    try {
      entries = Array.from(Deno.readDirSync(absDir));
    } catch {
      return;
    }
    entries.sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      if (entry.isSymlink) continue;
      const abs = path.join(absDir, entry.name);
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory) {
        if (options.useDefaultExcludes && DEFAULT_IGNORED_DIRS.has(entry.name)) {
          continue;
        }
        if (gitignore.isIgnored(rel, true)) continue;
        visit(abs, rel);
      } else if (entry.isFile) {
        if (gitignore.isIgnored(rel, false)) continue;
        if (allowed(rel)) files.push(rel);
      }
    }
  };

  visit(scopeAbs, scopeRel);
  files.sort(compareStrings);
  return files;
}
