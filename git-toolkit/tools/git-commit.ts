import { z } from "zod";
import {
  assertSafeRef,
  cleanStderr,
  currentBranch,
  ensureGitRepo,
  resolveCommit,
  resolveHead,
  runGit,
} from "../shared/git.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  message: z.string().min(1).max(5000).describe(
    "Commit message passed to git commit -m. Must contain non-whitespace text.",
  ),
  expectedHead: z.string().optional().describe(
    "Optional guard: ref or commit hash expected to be HEAD before committing. If HEAD differs (concurrent commit, branch switch, rebase), the commit is rejected with HEAD_MISMATCH and nothing is committed.",
  ),
  dryRun: z.boolean().optional().describe(
    "Validate the commit preconditions (staged files, no unmerged paths, expectedHead) and return what would be committed without running git commit. Default false.",
  ),
  skipHooks: z.boolean().optional().describe(
    "Pass --no-verify to git commit, skipping pre-commit and commit-msg hooks. Default false (hooks run as usual).",
  ),
  allowEmpty: z.boolean().optional().describe(
    "Allow committing with no staged changes (git commit --allow-empty). Default false.",
  ),
});

function parseNullSeparated(text: string): string[] {
  return text.split("\0").filter((token) => token.length > 0);
}

export function toolMeta() {
  return {
    name: "git_commit",
    title: "Commit Staged Changes",
    description:
      "Create a git commit from the currently staged index with a clear error envelope. " +
      "Pre-checks that the directory is a git working tree, that no paths are unmerged, that something is staged (unless allowEmpty=true), and optionally that HEAD still matches expectedHead (HEAD_MISMATCH guard against concurrent changes). " +
      "Supports dryRun to validate preconditions without committing and skipHooks to pass --no-verify. " +
      "Returns the new commit hash/short hash/subject, branch and committed file list. Stage files with git_stage first and review with git_diff staged=true.",
    tags: ["write", "history"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const message = parsed.message.replace(/\r\n/g, "\n").trim();
    if (message.length === 0) {
      throw new ToolError("INVALID_INPUT", "message must contain non-whitespace text.");
    }
    const dryRun = parsed.dryRun ?? false;
    const skipHooks = parsed.skipHooks ?? false;
    const allowEmpty = parsed.allowEmpty ?? false;
    const expectedHeadInput = parsed.expectedHead !== undefined
      ? assertSafeRef(parsed.expectedHead, "expectedHead")
      : undefined;

    await ensureGitRepo();

    const currentHead = await resolveHead();
    if (expectedHeadInput !== undefined) {
      const expectedHash = await resolveCommit(expectedHeadInput);
      if (currentHead === null || currentHead !== expectedHash) {
        throw new ToolError(
          "HEAD_MISMATCH",
          "HEAD does not match expectedHead; refusing to commit.",
          {
            details: { expectedHead: expectedHash, actualHead: currentHead },
            hint: "HEAD moved since it was inspected. Check git_status and git_log, then retry with the current HEAD if appropriate.",
          },
        );
      }
    }

    const unmergedResult = await runGit(["ls-files", "--unmerged", "-z"], {
      allowFailure: true,
    });
    if (unmergedResult.stdout.length > 0) {
      const unmergedPaths = new Set<string>();
      for (const entry of parseNullSeparated(unmergedResult.stdout)) {
        const tab = entry.indexOf("\t");
        if (tab !== -1) unmergedPaths.add(entry.slice(tab + 1));
      }
      const paths = Array.from(unmergedPaths).sort();
      throw new ToolError(
        "UNMERGED_PATHS",
        `There are unresolved merge conflicts in ${paths.length} path(s).`,
        {
          details: { paths: paths.slice(0, 50) },
          hint: "Resolve the conflicts, stage the resolved files with git_stage, then commit again.",
        },
      );
    }

    const stagedResult = await runGit(["diff", "--cached", "--name-only", "-z"]);
    const stagedFiles = parseNullSeparated(stagedResult.stdout);

    if (stagedFiles.length === 0 && !allowEmpty) {
      throw new ToolError(
        "NOTHING_STAGED",
        "There are no staged changes to commit.",
        {
          hint: "Stage the intended files with git_stage, then call git_commit again (or pass allowEmpty: true).",
        },
      );
    }

    const branch = await currentBranch();

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        branch,
        head: currentHead,
        staged: stagedFiles,
        message,
        hint: "Dry run only: nothing was committed. Call git_commit without dryRun to commit these staged files.",
      };
    }

    const commitArgs: string[] = ["commit", "-m", message];
    if (skipHooks) commitArgs.push("--no-verify");
    if (allowEmpty) commitArgs.push("--allow-empty");

    try {
      await runGit(commitArgs);
    } catch (error) {
      if (error instanceof ToolError) {
        const details = error.details as { stderr?: string } | undefined;
        const stderr = cleanStderr(details?.stderr ?? error.message).toLowerCase();
        if (
          stderr.includes("nothing added to commit") ||
          stderr.includes("nothing to commit") ||
          stderr.includes("no changes added to commit")
        ) {
          throw new ToolError("NOTHING_STAGED", "There are no staged changes to commit.", {
            details: error.details,
            hint: "Stage the intended files with git_stage, then call git_commit again.",
          });
        }
        if (
          stderr.includes("tell me who you are") ||
          stderr.includes("author identity unknown") ||
          stderr.includes("unable to auto-detect email") ||
          stderr.includes("empty ident") ||
          stderr.includes("please tell me who you are")
        ) {
          throw new ToolError(
            "GIT_IDENTITY_MISSING",
            "Git author/committer identity is not configured.",
            {
              details: error.details,
              hint: 'Configure git identity first, for example: git config user.name "Your Name" and git config user.email "you@example.com".',
            },
          );
        }
        // A hook can abort the commit; report it clearly.
        if (stderr.includes("pre-commit") || stderr.includes("commit-msg") || stderr.includes("hook")) {
          throw new ToolError(
            "COMMIT_HOOK_FAILED",
            "A git commit hook rejected or failed the commit.",
            {
              details: error.details,
              hint: "Fix the hook output, or retry with skipHooks: true if skipping hooks is acceptable.",
            },
          );
        }
      }
      throw error;
    }

    const newHead = await resolveHead();
    if (newHead === null) {
      throw new Error("Commit appeared to succeed but HEAD could not be resolved.");
    }
    const shortResult = await runGit(["rev-parse", "--short", "HEAD"]);
    const shortHash = shortResult.stdout.trim() || newHead.slice(0, 7);
    const subject = message.split("\n")[0]!.trim();

    return {
      ok: true,
      dryRun: false,
      branch,
      commit: {
        hash: newHead,
        shortHash,
        subject,
      },
      filesCommitted: stagedFiles,
      ...(allowEmpty && stagedFiles.length === 0 ? { hint: "Created an empty commit (allowEmpty=true)." } : {}),
    };
  } catch (error) {
    return toFailure(error);
  }
}
