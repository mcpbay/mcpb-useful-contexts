import { z } from "zod";
import { ensureGitRepo, resolveHead, runGit } from "../shared/git.ts";
import { normalizeGitPaths } from "../shared/paths.ts";
import { toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  paths: z.array(z.string()).min(1).describe(
    "Project-relative file or directory paths to unstage (restore from index to HEAD state). Plain paths only: no absolute paths, no '..', no leading '-'.",
  ),
});

export function toolMeta() {
  return {
    name: "git_unstage",
    title: "Unstage Paths",
    description:
      "Unstage explicit project-relative paths without touching the working tree. Uses git restore --staged when HEAD exists, or git rm --cached on an unborn branch. " +
      "Paths are validated and passed after '--'. Review the result with git_status.",
    tags: ["write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const paths = normalizeGitPaths(parsed.paths, "paths", { allowDot: true });

    await ensureGitRepo();
    const head = await resolveHead();

    if (head !== null) {
      await runGit(["restore", "--staged", "--", ...paths]);
    } else {
      await runGit(["rm", "--cached", "--quiet", "--", ...paths]);
    }

    return {
      ok: true,
      paths,
      hint: "Paths unstaged. The working tree was not modified; review with git_status.",
    };
  } catch (error) {
    return toFailure(error);
  }
}
