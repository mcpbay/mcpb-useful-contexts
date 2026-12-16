import { z } from "zod";
import { assertSafeRef, ensureGitRepo, normalizeNewlines, runGit } from "../shared/git.ts";
import { normalizeGitPath } from "../shared/paths.ts";
import { toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  ref: z.string().optional().describe(
    "Revision to walk, e.g. HEAD, main, a tag or a commit hash. Default HEAD. Must not start with '-'.",
  ),
  path: z.string().optional().describe(
    "Project-relative file or directory path to limit history to commits touching it.",
  ),
  author: z.string().min(1).optional().describe(
    "Only commits whose author matches this text (git --author).",
  ),
  since: z.string().min(1).optional().describe(
    "Only commits after this date (git --since), e.g. '2 weeks ago' or '2024-01-01'.",
  ),
  until: z.string().min(1).optional().describe(
    "Only commits before this date (git --until).",
  ),
  grep: z.string().min(1).optional().describe(
    "Only commits whose message matches this regex/text (git --grep).",
  ),
  skip: z.number().int().min(0).max(100000).optional().describe(
    "Number of commits to skip for pagination. Default 0.",
  ),
  limit: z.number().int().min(1).max(100).optional().describe(
    "Maximum commits returned. Default 10.",
  ),
  includeBody: z.boolean().optional().describe(
    "Include the commit body (clipped to 2000 characters) when non-empty. Default false.",
  ),
});

interface ILogCommit {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
  body?: string;
}

export interface IParsedCommitMeta extends ILogCommit {
  parents: string[];
}

export function toolMeta() {
  return {
    name: "git_log",
    title: "Git Log",
    description:
      "List recent commits compactly: full and short hash, author, ISO date, subject and optionally a clipped body. " +
      "Filter by ref, path, author, since/until and message regex. Supports skip/limit pagination with hasMore/nextSkip, and checks limit+1 commits so hasMore is accurate. " +
      "Use this instead of raw git log to inspect history with bounded output.",
    tags: ["read", "history"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export function splitCommitMeta(meta: string): IParsedCommitMeta | null {
  const cleaned = meta.replace(/^\n+/, "");
  if (cleaned.trim().length === 0) return null;
  const fields = cleaned.split("\x1f");
  const hash = fields[0] ?? "";
  if (!/^[0-9a-f]{40}$/.test(hash)) return null;
  const parentsRaw = (fields[4] ?? "").trim();
  const bodyRaw = fields.slice(6).join("\x1f").trim();
  const commit: IParsedCommitMeta = {
    hash,
    shortHash: fields[1] ?? hash.slice(0, 7),
    author: fields[2] ?? "",
    date: fields[3] ?? "",
    parents: parentsRaw.length > 0 ? parentsRaw.split(/\s+/).filter(Boolean) : [],
    subject: fields[5] ?? "",
  };
  if (bodyRaw.length > 0) {
    commit.body = bodyRaw.length > 2000 ? `${bodyRaw.slice(0, 2000)}...` : bodyRaw;
  }
  return commit;
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const ref = assertSafeRef(parsed.ref ?? "HEAD", "ref");
    const path = parsed.path !== undefined
      ? normalizeGitPath(parsed.path, "path", { allowDot: true })
      : undefined;
    const skip = parsed.skip ?? 0;
    const limit = parsed.limit ?? 10;
    const includeBody = parsed.includeBody ?? false;

    await ensureGitRepo();

    const format = "%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%s%x1f%b%x1e";
    const gitArgs: string[] = [
      "log",
      "--no-color",
      `--format=${format}`,
      `--max-count=${limit + 1}`,
      `--skip=${skip}`,
    ];
    if (parsed.author !== undefined) gitArgs.push(`--author=${parsed.author}`);
    if (parsed.since !== undefined) gitArgs.push(`--since=${parsed.since}`);
    if (parsed.until !== undefined) gitArgs.push(`--until=${parsed.until}`);
    if (parsed.grep !== undefined) gitArgs.push(`--grep=${parsed.grep}`);
    gitArgs.push(ref);
    if (path !== undefined && path !== ".") gitArgs.push("--", path);

    const result = await runGit(gitArgs);
    const raw = normalizeNewlines(result.stdout);
    const commits: IParsedCommitMeta[] = [];
    for (const chunk of raw.split("\x1e")) {
      const commit = splitCommitMeta(chunk);
      if (commit !== null) commits.push(commit);
    }

    const hasMore = commits.length > limit;
    const page = commits.slice(0, limit).map((commit) => {
      const { parents: _parents, body, ...rest } = commit;
      return includeBody ? { ...rest, ...(body !== undefined ? { body } : {}) } : rest;
    });

    const response: Record<string, unknown> = {
      ok: true,
      ref,
      skip,
      count: page.length,
      hasMore,
      commits: page,
    };
    if (path !== undefined) response.path = path;
    if (hasMore) response.nextSkip = skip + page.length;
    return response;
  } catch (error) {
    return toFailure(error);
  }
}
