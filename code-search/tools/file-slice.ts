import { z } from "zod";
import { createGitIgnore } from "../shared/gitignore.ts";
import { resolveExistingPath } from "../shared/paths.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { clipLine, decodeUtf8, splitLines } from "../shared/text.ts";
import { errorMessage, parseArgs } from "../shared/tooling.ts";

const MAX_FILE_BYTES = 10 * 1024 * 1024;

const inputSchema = z.object({
  path: z.string().describe(
    "Path to the file, relative to the project root (forward slashes recommended).",
  ),
  startLine: z.number().int().min(1).optional().describe(
    "1-based first line to return. Default 1.",
  ),
  endLine: z.number().int().min(1).optional().describe(
    "1-based last line to return (inclusive). Defaults to startLine + maxLines - 1. Must be >= startLine.",
  ),
  maxLines: z.number().int().min(1).max(500).optional().describe(
    "Maximum number of lines returned when endLine is omitted. Default 120.",
  ),
  maxLineLength: z.number().int().min(1).max(2000).optional().describe(
    "Maximum characters returned per line; longer lines are clipped with '...'. Default 300.",
  ),
});

export function toolMeta() {
  return {
    name: "file_slice",
    title: "Read a Line Range from a File",
    description:
      "Read a bounded range of lines from a project file with 1-based line numbers. " +
      "Use this instead of reading whole large files when you need only a specific section or a line found by search_text. " +
      "Returns the total line count plus nextStartLine and hasMore when more lines follow, so you can page through the file cheaply. Long lines are clipped. Files matched by .gitignore are refused.",
    tags: ["files", "read"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const startLine = parsed.startLine ?? 1;
    const maxLines = parsed.maxLines ?? 120;
    const maxLineLength = parsed.maxLineLength ?? 300;
    let endLine = parsed.endLine;

    if (endLine !== undefined && endLine < startLine) {
      throw new ToolError(
        "INVALID_INPUT",
        `endLine (${endLine}) must be greater than or equal to startLine (${startLine}).`,
      );
    }
    if (endLine === undefined) {
      endLine = startLine + maxLines - 1;
    } else if (endLine - startLine + 1 > maxLines) {
      endLine = startLine + maxLines - 1;
    }

    const resolved = resolveExistingPath(parsed.path, { expected: "file" });

    if (createGitIgnore().isIgnored(resolved.relativePath, false)) {
      throw new ToolError(
        "GITIGNORED_PATH",
        `"${resolved.relativePath}" is ignored by .gitignore.`,
        {
          hint: "Files matched by .gitignore are not read. Edit .gitignore if this file should be accessible.",
        },
      );
    }

    let size: number;
    try {
      size = Deno.statSync(resolved.absolutePath).size;
    } catch (error) {
      throw new ToolError("FILE_IO_ERROR", `Could not access "${resolved.relativePath}": ${errorMessage(error)}`);
    }
    if (size > MAX_FILE_BYTES) {
      throw new ToolError(
        "FILE_TOO_LARGE",
        `"${resolved.relativePath}" is larger than ${MAX_FILE_BYTES} bytes.`,
        { hint: "Use search_text to locate the relevant lines, or read a smaller file." },
      );
    }

    let text: string;
    try {
      const bytes = Deno.readFileSync(resolved.absolutePath);
      text = decodeUtf8(bytes);
    } catch (error) {
      throw new ToolError("FILE_IO_ERROR", `Could not read "${resolved.relativePath}": ${errorMessage(error)}`);
    }

    const allLines = splitLines(text);
    const totalLines = allLines.length;
    const lines: Array<{ line: number; text: string }> = [];

    if (startLine <= totalLines) {
      const last = Math.min(endLine, totalLines);
      for (let line = startLine; line <= last; line++) {
        lines.push({ line, text: clipLine(allLines[line - 1]!, maxLineLength) });
      }
    }

    const actualEnd = lines.length > 0 ? lines[lines.length - 1]!.line : startLine - 1;
    const hasMore = actualEnd < totalLines;

    return {
      ok: true,
      path: resolved.relativePath,
      startLine,
      endLine: actualEnd,
      totalLines,
      hasMore,
      ...(hasMore ? { nextStartLine: actualEnd + 1 } : {}),
      lines,
    };
  } catch (error) {
    return toFailure(error);
  }
}
