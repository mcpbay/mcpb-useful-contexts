import { z } from "zod";
import { ensureGitRepo, normalizeNewlines, runGit } from "../shared/git.ts";
import { resolveExistingProjectPath } from "../shared/paths.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  path: z.string().describe(
    "Project-relative path to the file to blame.",
  ),
  startLine: z.number().int().min(1).optional().describe(
    "1-based first line to blame. Default 1.",
  ),
  endLine: z.number().int().min(1).optional().describe(
    "1-based last line to blame (inclusive). Omit to take up to maxLines lines from startLine. Must be >= startLine.",
  ),
  maxLines: z.number().int().min(1).max(200).optional().describe(
    "Maximum lines returned when endLine is omitted. Default 60.",
  ),
  ignoreWhitespace: z.boolean().optional().describe(
    "Ignore whitespace-only changes when attributing lines (git blame -w). Default false.",
  ),
  maxLineLength: z.number().int().min(1).max(2000).optional().describe(
    "Maximum characters returned for each line of content. Default 300.",
  ),
});

interface ICommitInfo {
  author: string;
  date: string | null;
  summary: string;
}

function clip(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}...`;
}

export function toolMeta() {
  return {
    name: "git_blame",
    title: "Git Blame Range",
    description:
      "Attribute a bounded range of lines in one file to commits. Returns compact output: lines reference an 8-character commit hash and text, while commit metadata (author, ISO date, clipped summary) is deduplicated in a commits map. " +
      "Caps output with maxLines (default 60, max 200) and nextStartLine pagination; avoids the very verbose full porcelain blame output. Use it to understand why a specific block exists.",
    tags: ["read", "blame"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const startLine = parsed.startLine ?? 1;
    const maxLines = parsed.maxLines ?? 60;
    const maxLineLength = parsed.maxLineLength ?? 300;
    const ignoreWhitespace = parsed.ignoreWhitespace ?? false;

    if (parsed.endLine !== undefined && parsed.endLine < startLine) {
      throw new ToolError(
        "INVALID_INPUT",
        `endLine (${parsed.endLine}) must be greater than or equal to startLine (${startLine}).`,
      );
    }

    const resolved = resolveExistingProjectPath(parsed.path, { expected: "file" });
    await ensureGitRepo();

    let range: string;
    if (parsed.endLine !== undefined) {
      const cappedEnd = Math.min(parsed.endLine, startLine + maxLines - 1);
      range = `${startLine},${cappedEnd}`;
    } else {
      range = `${startLine},+${maxLines}`;
    }

    const gitArgs: string[] = ["blame", "--line-porcelain"];
    if (ignoreWhitespace) gitArgs.push("-w");
    gitArgs.push("-L", range, "--", resolved.relativePath);

    const result = await runGit(gitArgs);
    const raw = normalizeNewlines(result.stdout);
    const rawLines = raw.split("\n");
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();

    const commits: Record<string, ICommitInfo> = {};
    const lines: Array<{ line: number; hash: string; text: string }> = [];

    let i = 0;
    while (i < rawLines.length) {
      const header = rawLines[i]!;
      const match = /^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/.exec(header);
      if (!match) {
        i++;
        continue;
      }
      const sha = match[1]!;
      const finalLine = Number(match[2]);
      i++;
      let author = "";
      let authorTime: number | null = null;
      let summary = "";
      let content: string | null = null;
      while (i < rawLines.length) {
        const line = rawLines[i]!;
        if (line.startsWith("\t")) {
          content = line.slice(1);
          i++;
          break;
        }
        if (line.startsWith("author ")) author = line.slice("author ".length);
        else if (line.startsWith("author-time ")) {
          const parsedTime = Number(line.slice("author-time ".length));
          if (Number.isFinite(parsedTime)) authorTime = parsedTime;
        } else if (line.startsWith("summary ")) summary = line.slice("summary ".length);
        i++;
      }
      if (content === null) continue;
      const shortHash = sha.slice(0, 8);
      if (!(shortHash in commits)) {
        commits[shortHash] = {
          author: author || "(unknown)",
          date: authorTime !== null ? new Date(authorTime * 1000).toISOString() : null,
          summary: clip(summary, 200),
        };
      }
      lines.push({
        line: finalLine,
        hash: shortHash,
        text: clip(content, maxLineLength),
      });
    }

    const lastLine = lines.length > 0 ? lines[lines.length - 1]!.line : startLine - 1;
    const hasMore = parsed.endLine === undefined && lines.length >= maxLines;
    const response: Record<string, unknown> = {
      ok: true,
      path: resolved.relativePath,
      startLine: lines.length > 0 ? lines[0]!.line : startLine,
      endLine: lastLine,
      hasMore,
      commits,
      lines,
    };
    if (hasMore) {
      response.nextStartLine = lastLine + 1;
      response.hint = "More lines follow. Call git_blame again with startLine=nextStartLine.";
    }
    return response;
  } catch (error) {
    return toFailure(error);
  }
}
