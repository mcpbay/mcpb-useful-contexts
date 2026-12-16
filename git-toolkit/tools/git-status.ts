import { z } from "zod";
import { ensureGitRepo, normalizeNewlines, runGit } from "../shared/git.ts";
import { toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  includeUntracked: z.boolean().optional().describe(
    "Include untracked files (collapsed directories as reported by git). Default true.",
  ),
  limit: z.number().int().min(1).max(1000).optional().describe(
    "Maximum entries returned in each status list (staged, unstaged, untracked, conflicted). Counts are always complete. Default 100.",
  ),
});

interface IStatusEntry {
  status: string;
  path: string;
  origPath?: string;
}

export function toolMeta() {
  return {
    name: "git_status",
    title: "Git Status",
    description:
      "Return a compact structured git status: branch name, detached state, commit oid, upstream/ahead/behind, clean flag, and staged/unstaged/untracked/conflicted path lists with full counts. " +
      "Uses porcelain v2 output so it is stable across locales. Lists are capped by limit (counts are not); check truncated to know if more entries exist. " +
      "Use this before staging or committing to see exactly what changed.",
    tags: ["read"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const limit = parsed.limit ?? 100;
    const includeUntracked = parsed.includeUntracked ?? true;

    await ensureGitRepo();
    const result = await runGit([
      "status",
      "--porcelain=v2",
      "--branch",
      "-z",
      `--untracked-files=${includeUntracked ? "normal" : "no"}`,
    ]);

    const tokens = normalizeNewlines(result.stdout).split("\0").filter((token) => token.length > 0);

    let oid: string | null = null;
    let head: string | null = null;
    let upstream: string | null = null;
    let ahead: number | null = null;
    let behind: number | null = null;

    const staged: IStatusEntry[] = [];
    const unstaged: IStatusEntry[] = [];
    const untracked: string[] = [];
    const conflicted: IStatusEntry[] = [];
    let stagedCount = 0;
    let unstagedCount = 0;
    let untrackedCount = 0;
    let conflictedCount = 0;

    const pushStaged = (entry: IStatusEntry): void => {
      stagedCount++;
      if (staged.length < limit) staged.push(entry);
    };
    const pushUnstaged = (entry: IStatusEntry): void => {
      unstagedCount++;
      if (unstaged.length < limit) unstaged.push(entry);
    };
    const pushUntracked = (path: string): void => {
      untrackedCount++;
      if (untracked.length < limit) untracked.push(path);
    };
    const pushConflicted = (entry: IStatusEntry): void => {
      conflictedCount++;
      if (conflicted.length < limit) conflicted.push(entry);
    };

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.startsWith("# branch.oid ")) {
        const value = token.slice("# branch.oid ".length).trim();
        oid = value === "(initial)" ? null : value;
        continue;
      }
      if (token.startsWith("# branch.head ")) {
        const value = token.slice("# branch.head ".length).trim();
        head = value;
        continue;
      }
      if (token.startsWith("# branch.upstream ")) {
        upstream = token.slice("# branch.upstream ".length).trim();
        continue;
      }
      if (token.startsWith("# branch.ab ")) {
        const match = /^\+(\d+) -(\d+)$/.exec(token.slice("# branch.ab ".length).trim());
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
        continue;
      }
      if (token.startsWith("# ")) continue;

      const kind = token[0];
      if (kind === "?") {
        pushUntracked(token.slice(2));
        continue;
      }
      if (kind === "!") continue;

      const parts = token.split(" ");
      if (kind === "1") {
        const xy = parts[1] ?? "..";
        const path = parts.slice(8).join(" ");
        const x = xy[0]!;
        const y = xy[1]!;
        if (x !== ".") pushStaged({ status: x, path });
        if (y !== ".") pushUnstaged({ status: y, path });
      } else if (kind === "2") {
        const xy = parts[1] ?? "..";
        const path = parts.slice(9).join(" ");
        const origPath = tokens[i + 1] ?? undefined;
        if (origPath !== undefined) i++;
        const x = xy[0]!;
        const y = xy[1]!;
        if (x !== ".") {
          pushStaged({
            status: x,
            path,
            ...(origPath !== undefined ? { origPath } : {}),
          });
        }
        if (y !== ".") {
          pushUnstaged({
            status: y,
            path,
            ...(origPath !== undefined ? { origPath } : {}),
          });
        }
      } else if (kind === "u") {
        const xy = parts[1] ?? "UU";
        const path = parts.slice(10).join(" ");
        pushConflicted({ status: xy, path });
      }
    }

    const detached = head === "(detached)";
    const branch: Record<string, unknown> = {
      name: detached ? null : head,
      detached,
      oid,
    };
    if (upstream !== null) {
      branch.upstream = upstream;
      branch.ahead = ahead ?? 0;
      branch.behind = behind ?? 0;
    }

    const truncated = stagedCount > staged.length || unstagedCount > unstaged.length ||
      untrackedCount > untracked.length || conflictedCount > conflicted.length;
    const clean = stagedCount + unstagedCount + untrackedCount + conflictedCount === 0;

    const response: Record<string, unknown> = {
      ok: true,
      branch,
      clean,
      counts: {
        staged: stagedCount,
        unstaged: unstagedCount,
        untracked: untrackedCount,
        conflicted: conflictedCount,
      },
      staged,
      unstaged,
      untracked,
      conflicted,
      truncated,
    };
    if (truncated) {
      response.hint =
        `Some status lists were capped at limit=${limit}. Counts are complete; use git_diff paths or inspect specific paths for details.`;
    }
    return response;
  } catch (error) {
    return toFailure(error);
  }
}
