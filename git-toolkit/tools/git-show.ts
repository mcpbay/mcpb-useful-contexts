import { z } from "zod";
import { parseUnifiedDiff } from "../shared/diff.ts";
import {
  assertSafeRef,
  ensureGitRepo,
  normalizeNewlines,
  resolveCommit,
  runGit,
} from "../shared/git.ts";
import { toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";
import { splitCommitMeta } from "./git-log.ts";

const inputSchema = z.object({
  ref: z.string().describe(
    "Commit reference to show: hash, branch, tag or revision like HEAD, HEAD~1, main. Must not start with '-'.",
  ),
  includePatch: z.boolean().optional().describe(
    "Include parsed file changes and hunks. Default true.",
  ),
  contextLines: z.number().int().min(0).max(10).optional().describe(
    "Lines of context around each changed line. Default 3.",
  ),
  maxFiles: z.number().int().min(1).max(200).optional().describe(
    "Maximum files included in files when includePatch is true. Default 30.",
  ),
  maxBytes: z.number().int().min(1024).max(262144).optional().describe(
    "Approximate byte budget for returned hunk lines. Default 32768.",
  ),
});

export function toolMeta() {
  return {
    name: "git_show",
    title: "Show Commit",
    description:
      "Show one commit: hash, short hash, author, ISO date, parents, subject, optional clipped body (2000 chars), and (by default) the same bounded structured file/hunk diff returned by git_diff for that commit. " +
      "Resolves the ref to a commit first, so branches, tags and revisions like HEAD~1 work. Combine with git_log to inspect history cheaply without raw git show patches.",
    tags: ["read", "history", "diff"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const ref = assertSafeRef(parsed.ref, "ref");
    const includePatch = parsed.includePatch ?? true;
    const contextLines = parsed.contextLines ?? 3;
    const maxFiles = parsed.maxFiles ?? 30;
    const maxBytes = parsed.maxBytes ?? 32768;

    await ensureGitRepo();
    const hash = await resolveCommit(ref);

    const format = "%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%s%x1f%b%x1e";
    const gitArgs: string[] = [
      "show",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      `--format=${format}`,
      `--unified=${contextLines}`,
    ];
    if (!includePatch) gitArgs.push("--no-patch");
    gitArgs.push(hash);

    const result = await runGit(gitArgs);
    const stdout = normalizeNewlines(result.stdout);
    const metaEnd = stdout.indexOf("\x1e");
    const metaText = metaEnd === -1 ? stdout : stdout.slice(0, metaEnd);
    const patchText = metaEnd === -1 ? "" : stdout.slice(metaEnd + 1);

    const commit = splitCommitMeta(metaText);
    if (commit === null) {
      throw new Error("Could not parse git show output.");
    }

    const response: Record<string, unknown> = {
      ok: true,
      commit: {
        hash: commit.hash,
        shortHash: commit.shortHash,
        author: commit.author,
        date: commit.date,
        parents: commit.parents,
        subject: commit.subject,
        ...(commit.body !== undefined ? { body: commit.body } : {}),
      },
    };

    if (includePatch) {
      const parsedDiff = parseUnifiedDiff(patchText, { maxFiles, maxBytes });
      response.files = parsedDiff.files;
      response.summary = parsedDiff.summary;
      response.truncated = parsedDiff.truncated;
      if (parsedDiff.truncatedBy !== undefined) {
        response.truncatedBy = parsedDiff.truncatedBy;
        response.hint = parsedDiff.truncatedBy === "maxFiles"
          ? "More files changed than maxFiles. Show fewer changes with git_diff ref=<commit> paths=[...] or raise maxFiles."
          : "Hunk lines exceeded maxBytes. Inspect specific files with git_diff ref=<commit> paths=[...], reduce contextLines, or raise maxBytes.";
      }
    }
    return response;
  } catch (error) {
    return toFailure(error);
  }
}
