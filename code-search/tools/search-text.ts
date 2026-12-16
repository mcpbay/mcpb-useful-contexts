import { z } from "zod";
import { decodeCursor, encodeCursor } from "../shared/cursor.ts";
import { createGitIgnore } from "../shared/gitignore.ts";
import { compileGlobList, type ICompiledGlob } from "../shared/glob.ts";
import { projectAbsolute, resolveExistingPath } from "../shared/paths.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import {
  clipLine,
  collectProjectFiles,
  decodeUtf8,
  looksBinary,
  splitLines,
} from "../shared/text.ts";
import { errorMessage, parseArgs } from "../shared/tooling.ts";

const MAX_FILE_BYTES = 2 * 1024 * 1024;

const inputSchema = z.object({
  pattern: z.string().min(1).max(2000).describe(
    "Text or regular expression to search for inside each line (JavaScript regex syntax, without slashes).",
  ),
  literal: z.boolean().optional().describe(
    "Treat pattern as a literal string instead of a regular expression. Default false.",
  ),
  path: z.string().optional().describe(
    'Project-relative file or directory scope to search. Defaults to the project root ".".',
  ),
  include: z.array(z.string()).optional().describe(
    'Glob patterns selecting files, e.g. ["**/*.ts", "src/**"]. Patterns without "/" match the file basename anywhere. Omit to search all files.',
  ),
  exclude: z.array(z.string()).optional().describe(
    'Additional glob patterns to skip files, e.g. ["*.test.ts", "docs/**"]. Combined with default excluded directories and .gitignore rules.',
  ),
  caseSensitive: z.boolean().optional().describe(
    "Case-sensitive matching. Default true.",
  ),
  useDefaultExcludes: z.boolean().optional().describe(
    "Skip default ignored directories (.git, node_modules, context_modules, dist, build, coverage, vendor, etc.). Default true. Files matched by the project .gitignore are always skipped regardless of this option.",
  ),
  contextLines: z.number().int().min(0).max(5).optional().describe(
    "Number of lines before and after each match to include (clipped strings). Default 0.",
  ),
  maxMatches: z.number().int().min(1).max(500).optional().describe(
    "Maximum matches returned in this page. Default 50.",
  ),
  maxMatchesPerFile: z.number().int().min(1).max(100).optional().describe(
    "Maximum matches returned per file in this page. Default 20.",
  ),
  maxLineLength: z.number().int().min(1).max(2000).optional().describe(
    "Maximum characters for each returned line or context line. Long lines are clipped around the match. Default 240.",
  ),
  maxBytes: z.number().int().min(1024).max(262144).optional().describe(
    "Approximate byte budget for the serialized matches array. Default 32768. At least one match is returned.",
  ),
  cursor: z.string().optional().describe(
    "Opaque nextCursor returned by a previous call, to continue with the next page of matches.",
  ),
});

interface IMatchEntry {
  line: number;
  column: number;
  text: string;
  before?: string[];
  after?: string[];
}

interface IFileGroup {
  path: string;
  matches: IMatchEntry[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clipAround(line: string, matchIndex: number, maxLength: number): string {
  if (line.length <= maxLength) return line;
  let start = Math.max(0, matchIndex - Math.floor(maxLength / 4));
  let end = Math.min(line.length, start + maxLength);
  if (end - start < maxLength) start = Math.max(0, end - maxLength);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < line.length ? "..." : "";
  return `${prefix}${line.slice(start, end)}${suffix}`;
}

export function toolMeta() {
  return {
    name: "search_text",
    title: "Search Text in Project Files",
    description:
      "Search project files for a regex or literal pattern and return compact, bounded matches grouped by file. " +
      "Use instead of raw grep when you only need relevant lines: results include 1-based line and column, long lines are clipped around the match, optional context lines are provided, files matched by .gitignore and common generated/vendor directories are skipped by default, and output is capped by maxMatches, maxMatchesPerFile and maxBytes with cursor pagination. " +
      "Use include/exclude globs to narrow files and path to narrow the scope. Binary files and files larger than 2 MiB are skipped.",
    tags: ["search"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const skipTotal = decodeCursor(parsed.cursor);

    const include = compileGlobList(parsed.include, "include");
    const exclude = compileGlobList(parsed.exclude, "exclude");
    const caseSensitive = parsed.caseSensitive ?? true;
    const contextLines = parsed.contextLines ?? 0;
    const maxMatches = parsed.maxMatches ?? 50;
    const maxMatchesPerFile = parsed.maxMatchesPerFile ?? 20;
    const maxLineLength = parsed.maxLineLength ?? 240;
    const maxBytes = parsed.maxBytes ?? 32768;
    const useDefaultExcludes = parsed.useDefaultExcludes ?? true;

    const patternSource = parsed.literal ? escapeRegExp(parsed.pattern) : parsed.pattern;
    let regex: RegExp;
    try {
      regex = new RegExp(patternSource, caseSensitive ? "g" : "gi");
    } catch (error) {
      throw new ToolError(
        "INVALID_PATTERN",
        `pattern is not a valid regular expression: ${errorMessage(error)}`,
        { hint: "Fix the regex syntax or pass literal=true to search for the exact text." },
      );
    }

    const scope = resolveExistingPath(parsed.path ?? ".", { allowRoot: true });

    if (
      scope.relativePath !== "" &&
      createGitIgnore().isIgnored(scope.relativePath, scope.kind === "directory")
    ) {
      throw new ToolError(
        "GITIGNORED_PATH",
        `"${scope.relativePath}" is ignored by .gitignore.`,
        {
          hint: "Files and directories matched by .gitignore are not searched. Edit .gitignore or search a different scope.",
        },
      );
    }

    const allowed = (relPath: string): boolean => {
      if (include.length > 0 && !include.some((glob: ICompiledGlob) => glob.matches(relPath))) {
        return false;
      }
      if (exclude.some((glob: ICompiledGlob) => glob.matches(relPath))) return false;
      return true;
    };

    let candidateFiles: string[];
    if (scope.kind === "file") {
      candidateFiles = allowed(scope.relativePath) ? [scope.relativePath] : [];
    } else {
      candidateFiles = collectProjectFiles(scope.absolutePath, scope.relativePath, {
        include,
        exclude,
        useDefaultExcludes,
      });
    }

    const rootAbs = Deno.cwd();
    const groups: IFileGroup[] = [];
    const groupByPath = new Map<string, IFileGroup>();

    let skipped = skipTotal;
    let returned = 0;
    let filesScanned = 0;
    let skippedBinary = 0;
    let skippedLarge = 0;
    let usedBytes = 0;
    let stopped = false;
    let hasMore = false;

    const cleanupRegex = regex;

    outer: for (const fileRel of candidateFiles) {
      const abs = projectAbsolute(rootAbs, fileRel);
      let size = 0;
      try {
        size = Deno.statSync(abs).size;
      } catch (error) {
        throw new ToolError("FILE_IO_ERROR", `Could not access "${fileRel}": ${errorMessage(error)}`);
      }
      if (size > MAX_FILE_BYTES) {
        skippedLarge++;
        continue;
      }
      let bytes: Uint8Array;
      try {
        bytes = Deno.readFileSync(abs);
      } catch (error) {
        throw new ToolError("FILE_IO_ERROR", `Could not read "${fileRel}": ${errorMessage(error)}`);
      }
      if (looksBinary(bytes)) {
        skippedBinary++;
        continue;
      }

      filesScanned++;
      const lines = splitLines(decodeUtf8(bytes));
      let fileMatchCount = 0;

      for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        const line = lines[lineIndex]!;
        cleanupRegex.lastIndex = 0;
        while (true) {
          const match = cleanupRegex.exec(line);
          if (match === null) break;
          const matchIndex = match.index;
          if (match[0].length === 0) {
            cleanupRegex.lastIndex = matchIndex + 1;
          }

          if (stopped) {
            hasMore = true;
            break outer;
          }
          if (skipped > 0) {
            skipped--;
            continue;
          }
          if (
            returned >= maxMatches || fileMatchCount >= maxMatchesPerFile ||
            (returned > 0 && usedBytes >= maxBytes)
          ) {
            stopped = true;
            hasMore = true;
            break outer;
          }

          const lineNumber = lineIndex + 1;
          const entry: IMatchEntry = {
            line: lineNumber,
            column: matchIndex + 1,
            text: clipAround(line, matchIndex, maxLineLength),
          };
          if (contextLines > 0) {
            const before: string[] = [];
            for (
              let i = Math.max(0, lineIndex - contextLines);
              i < lineIndex;
              i++
            ) {
              before.push(clipLine(lines[i]!, maxLineLength));
            }
            const after: string[] = [];
            for (
              let i = lineIndex + 1;
              i <= Math.min(lines.length - 1, lineIndex + contextLines);
              i++
            ) {
              after.push(clipLine(lines[i]!, maxLineLength));
            }
            entry.before = before;
            entry.after = after;
          }

          const cost = JSON.stringify(entry).length + (groupByPath.has(fileRel) ? 0 : fileRel.length + 24);
          if (returned > 0 && usedBytes + cost > maxBytes) {
            stopped = true;
            hasMore = true;
            break outer;
          }

          let group = groupByPath.get(fileRel);
          if (!group) {
            group = { path: fileRel, matches: [] };
            groupByPath.set(fileRel, group);
            groups.push(group);
          }
          group.matches.push(entry);
          returned++;
          fileMatchCount++;
          usedBytes += cost;

          if (
            returned >= maxMatches || fileMatchCount >= maxMatchesPerFile ||
            usedBytes >= maxBytes
          ) {
            stopped = true;
          }
        }
      }
    }

    const response: Record<string, unknown> = {
      ok: true,
      pattern: parsed.pattern,
      literal: parsed.literal ?? false,
      caseSensitive,
      scope: scope.relativePath === "" ? "." : scope.relativePath,
      filesScanned,
      filesWithMatches: groups.length,
      matchCount: returned,
      matches: groups,
    };
    if (skippedBinary > 0 || skippedLarge > 0) {
      response.skipped = { binary: skippedBinary, large: skippedLarge };
    }
    response.truncated = hasMore;
    if (hasMore) {
      response.nextCursor = encodeCursor(skipTotal + returned);
      response.hint =
        `More matches exist. Call search_text again with the same arguments and cursor to continue, or narrow path/include/exclude or reduce contextLines.`;
    }
    return response;
  } catch (error) {
    return toFailure(error);
  }
}
