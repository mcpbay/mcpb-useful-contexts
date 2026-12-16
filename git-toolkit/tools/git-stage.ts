import { z } from "zod";
import { ensureGitRepo, runGit } from "../shared/git.ts";
import { normalizeGitPaths } from "../shared/paths.ts";
import { toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  paths: z.array(z.string()).min(1).describe(
    "Project-relative file or directory paths to stage (git add). Plain paths only: no absolute paths, no '..', no leading '-', no pathspec magic.",
  ),
  dryRun: z.boolean().optional().describe(
    "Show what would be staged without modifying the index (git add --dry-run). Default false.",
  ),
});

export function toolMeta() {
  return {
    name: "git_stage",
    title: "Stage Paths",
    description:
      "Stage explicit project-relative paths with git add (including deletions of tracked files). Supports dryRun. " +
      "Paths are validated (no absolute paths, no '..', no option-like values or pathspec magic) and passed after '--'. " +
      "After staging, review with git_diff staged=true or git_status before committing with git_commit.",
    tags: ["write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const dryRun = parsed.dryRun ?? false;
    const paths = normalizeGitPaths(parsed.paths, "paths", { allowDot: true });

    await ensureGitRepo();
    const gitArgs: string[] = ["add"];
    if (dryRun) gitArgs.push("--dry-run");
    gitArgs.push("--", ...paths);
    await runGit(gitArgs);

    const response: Record<string, unknown> = {
      ok: true,
      dryRun,
      paths,
    };
    if (dryRun) {
      response.hint = "Dry run only: the index was not modified. Call git_stage without dryRun to stage these paths.";
    } else {
      response.hint = "Paths staged. Review with git_diff staged=true or git_status, then commit with git_commit.";
    }
    return response;
  } catch (error) {
    return toFailure(error);
  }
}
