import { z } from "zod";
import { parseUnifiedDiff } from "../shared/diff.ts";
import { assertSafeRef, ensureGitRepo, runGit } from "../shared/git.ts";
import { normalizeGitPaths } from "../shared/paths.ts";
import { toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  staged: z.boolean().optional().describe(
    "Diff the index against HEAD (staged changes) instead of the working tree against the index. Default false.",
  ),
  ref: z.string().optional().describe(
    "Optional git revision or range passed to git diff (for example HEAD, HEAD~1, main..HEAD). Without staged, compares the working tree against ref; with staged, compares the index against ref. Must not start with '-'.",
  ),
  paths: z.array(z.string()).optional().describe(
    "Project-relative file or directory paths to limit the diff (plain paths, no globs, no '..').",
  ),
  contextLines: z.number().int().min(0).max(10).optional().describe(
    "Lines of context around each changed line (git --unified). Default 3.",
  ),
  maxFiles: z.number().int().min(1).max(200).optional().describe(
    "Maximum files included in files. Summary counts cover all changed files. Default 30.",
  ),
  maxBytes: z.number().int().min(1024).max(262144).optional().describe(
    "Approximate byte budget for returned hunk lines. Summary stats cover the full diff. Default 32768. At least the file metadata is still returned.",
  ),
});

export function toolMeta() {
  return {
    name: "git_diff",
    title: "Git Diff",
    description:
      "Return a compact structured git diff instead of raw patch text: per-file status, additions/deletions, binary flag, and bounded hunks with @@ headers and prefixed change lines. " +
      "Supports unstaged (default), staged=true, comparison against ref or a range via ref, and path filtering. " +
      "Output is capped by maxFiles and maxBytes with summary stats for the full diff and truncated/truncatedBy flags, so it stays cheap on large changes.",
    tags: ["read", "diff"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const staged = parsed.staged ?? false;
    const ref = parsed.ref !== undefined ? assertSafeRef(parsed.ref, "ref") : undefined;
    const paths = normalizeGitPaths(parsed.paths ?? [], "paths", { allowDot: true });
    const contextLines = parsed.contextLines ?? 3;
    const maxFiles = parsed.maxFiles ?? 30;
    const maxBytes = parsed.maxBytes ?? 32768;

    await ensureGitRepo();

    const gitArgs: string[] = [
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--find-renames",
      `--unified=${contextLines}`,
    ];
    if (staged) gitArgs.push("--cached");
    if (ref !== undefined) gitArgs.push(ref);
    if (paths.length > 0) gitArgs.push("--", ...paths);

    const result = await runGit(gitArgs);
    const parsedDiff = parseUnifiedDiff(result.stdout, { maxFiles, maxBytes });

    const kind = ref !== undefined
      ? (staged ? "staged-ref" : "ref")
      : (staged ? "staged" : "working");

    const source: Record<string, unknown> = { kind, contextLines };
    if (ref !== undefined) source.ref = ref;
    if (paths.length > 0) source.paths = paths;

    const response: Record<string, unknown> = {
      ok: true,
      source,
      files: parsedDiff.files,
      summary: parsedDiff.summary,
      truncated: parsedDiff.truncated,
    };
    if (parsedDiff.truncatedBy !== undefined) {
      response.truncatedBy = parsedDiff.truncatedBy;
      response.hint = parsedDiff.truncatedBy === "maxFiles"
        ? "More files changed than maxFiles. Narrow the diff with paths, or raise maxFiles."
        : "Hunk lines exceeded maxBytes. Narrow the diff with paths, reduce contextLines, or raise maxBytes for specific files.";
    }
    return response;
  } catch (error) {
    return toFailure(error);
  }
}
