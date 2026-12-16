import assert from "node:assert/strict";
import * as path from "node:path";
import { toolHandler as gitBlame, toolMeta as gitBlameMeta } from "../tools/git-blame.ts";
import { toolHandler as gitCommit, toolMeta as gitCommitMeta } from "../tools/git-commit.ts";
import { toolHandler as gitDiff, toolMeta as gitDiffMeta } from "../tools/git-diff.ts";
import { toolHandler as gitLog, toolMeta as gitLogMeta } from "../tools/git-log.ts";
import { toolHandler as gitShow, toolMeta as gitShowMeta } from "../tools/git-show.ts";
import { toolHandler as gitStage, toolMeta as gitStageMeta } from "../tools/git-stage.ts";
import { toolHandler as gitStatus, toolMeta as gitStatusMeta } from "../tools/git-status.ts";
import { toolHandler as gitUnstage, toolMeta as gitUnstageMeta } from "../tools/git-unstage.ts";

// deno-lint-ignore no-explicit-any
type AnyRecord = Record<string, any>;

interface ICommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

async function runRawGit(args: string[], cwd: string): Promise<ICommandResult> {
  const output = await new Deno.Command("git", {
    args,
    cwd,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  return {
    stdout: decoder.decode(output.stdout),
    stderr: decoder.decode(output.stderr),
    code: output.code,
  };
}

async function gitOk(args: string[], cwd: string): Promise<string> {
  const result = await runRawGit(args, cwd);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function writeFile(root: string, relativePath: string, content: string | Uint8Array): void {
  const absolute = path.join(root, ...relativePath.split("/"));
  Deno.mkdirSync(path.dirname(absolute), { recursive: true });
  Deno.writeFileSync(
    absolute,
    typeof content === "string" ? new TextEncoder().encode(content) : content,
  );
}

function readFile(root: string, relativePath: string): string {
  return Deno.readTextFileSync(path.join(root, ...relativePath.split("/")));
}

async function initRepo(root: string, author = "Test User", email = "test@example.com"): Promise<void> {
  await gitOk(["init", "-q", "-b", "main"], root);
  await gitOk(["config", "user.name", author], root);
  await gitOk(["config", "user.email", email], root);
  await gitOk(["config", "core.autocrlf", "false"], root);
  await gitOk(["config", "commit.gpgsign", "false"], root);
}

async function withTempDir(
  fn: (root: string) => Promise<void> | void,
  options: { git?: boolean } = {},
): Promise<void> {
  const originalCwd = Deno.cwd();
  const root = await Deno.makeTempDir({ prefix: "mcpb-git-toolkit-test-" });
  Deno.chdir(root);
  try {
    if (options.git !== false) await initRepo(root);
    await fn(root);
  } finally {
    Deno.chdir(originalCwd);
    try {
      await Deno.remove(root, { recursive: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

Deno.test("tool metadata exposes expected names and tags", () => {
  const metas = [
    [gitStatusMeta(), "git_status", ["read"]],
    [gitDiffMeta(), "git_diff", ["read", "diff"]],
    [gitLogMeta(), "git_log", ["read", "history"]],
    [gitShowMeta(), "git_show", ["read", "history", "diff"]],
    [gitBlameMeta(), "git_blame", ["read", "blame"]],
    [gitStageMeta(), "git_stage", ["write"]],
    [gitUnstageMeta(), "git_unstage", ["write"]],
    [gitCommitMeta(), "git_commit", ["write", "history"]],
  ] as const;
  for (const [meta, name, tags] of metas) {
    assert.equal(meta.name, name);
    assert.deepEqual(meta.tags, tags);
  }
});

Deno.test("tools report NOT_A_GIT_REPO outside a repository", async () => {
  await withTempDir(async () => {
    const status = (await gitStatus({})) as AnyRecord;
    assert.equal(status.ok, false);
    assert.equal(status.error.code, "NOT_A_GIT_REPO");

    const diff = (await gitDiff({})) as AnyRecord;
    assert.equal(diff.ok, false);
    assert.equal(diff.error.code, "NOT_A_GIT_REPO");
  }, { git: false });
});

Deno.test("git_status reports branch, staged, unstaged, untracked and truncation", async () => {
  await withTempDir(async (root) => {
    writeFile(root, "base.txt", "base\n");
    await gitOk(["add", "base.txt"], root);
    await gitOk(["commit", "-q", "-m", "Initial commit"], root);
    const headHash = await gitOk(["rev-parse", "HEAD"], root);

    const clean = (await gitStatus({})) as AnyRecord;
    assert.equal(clean.ok, true);
    assert.equal(clean.clean, true);
    assert.equal(clean.branch.name, "main");
    assert.equal(clean.branch.detached, false);
    assert.equal(clean.branch.oid, headHash);
    assert.deepEqual(clean.counts, { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 });

    writeFile(root, "base.txt", "base modified\n");
    writeFile(root, "staged.txt", "staged\n");
    await gitOk(["add", "staged.txt"], root);
    writeFile(root, "untracked1.txt", "u1\n");
    writeFile(root, "untracked2.txt", "u2\n");

    const dirty = (await gitStatus({})) as AnyRecord;
    assert.equal(dirty.ok, true);
    assert.equal(dirty.clean, false);
    assert.deepEqual(dirty.counts, { staged: 1, unstaged: 1, untracked: 2, conflicted: 0 });
    assert.deepEqual(dirty.staged, [{ status: "A", path: "staged.txt" }]);
    assert.deepEqual(dirty.unstaged, [{ status: "M", path: "base.txt" }]);
    assert.deepEqual(dirty.untracked, ["untracked1.txt", "untracked2.txt"]);
    assert.equal(dirty.truncated, false);

    const capped = (await gitStatus({ limit: 1 })) as AnyRecord;
    assert.equal(capped.ok, true);
    assert.equal(capped.truncated, true);
    assert.equal(capped.counts.untracked, 2);
    assert.equal(capped.untracked.length, 1);
    assert.ok(typeof capped.hint === "string");

    const noUntracked = (await gitStatus({ includeUntracked: false })) as AnyRecord;
    assert.equal(noUntracked.counts.untracked, 0);
    assert.deepEqual(noUntracked.untracked, []);
  });
});

Deno.test("git_status handles unborn branches and staged renames", async () => {
  await withTempDir(async (root) => {
    const unborn = (await gitStatus({})) as AnyRecord;
    assert.equal(unborn.ok, true);
    assert.equal(unborn.branch.name, "main");
    assert.equal(unborn.branch.oid, null);
    assert.equal(unborn.clean, true);

    writeFile(root, "old.txt", "rename me\n");
    await gitOk(["add", "old.txt"], root);
    await gitOk(["commit", "-q", "-m", "Initial"], root);
    await gitOk(["mv", "old.txt", "new.txt"], root);

    const renamed = (await gitStatus({})) as AnyRecord;
    assert.equal(renamed.ok, true);
    assert.deepEqual(renamed.staged, [{ status: "R", path: "new.txt", origPath: "old.txt" }]);
    assert.equal(renamed.counts.staged, 1);
    assert.equal(renamed.counts.unstaged, 0);
  });
});

Deno.test("git_diff returns bounded structured diffs for working, staged and ref scopes", async () => {
  await withTempDir(async (root) => {
    writeFile(root, "src/a.txt", "one\ntwo\nthree\nfour\nfive\n");
    writeFile(root, "src/b.txt", "b-one\nb-two\n");
    writeFile(root, "keep.txt", "keep\n");
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "Initial"], root);

    const clean = (await gitDiff({})) as AnyRecord;
    assert.equal(clean.ok, true);
    assert.deepEqual(clean.files, []);
    assert.deepEqual(clean.summary, {
      filesChanged: 0,
      filesReturned: 0,
      filesOmitted: 0,
      insertions: 0,
      deletions: 0,
    });
    assert.equal(clean.truncated, false);

    writeFile(root, "src/a.txt", "one\nTWO\nthree\nfour\nfive\nsix\n");
    writeFile(root, "src/b.txt", "b-one\nB-TWO\nb-two\n");
    await gitOk(["add", "src/b.txt"], root);

    const working = (await gitDiff({})) as AnyRecord;
    assert.equal(working.ok, true);
    assert.equal(working.source.kind, "working");
    assert.equal(working.files.length, 1);
    const fileA = working.files[0];
    assert.equal(fileA.path, "src/a.txt");
    assert.equal(fileA.status, "modified");
    assert.equal(fileA.additions, 2);
    assert.equal(fileA.deletions, 1);
    assert.ok(fileA.hunks[0].header.startsWith("@@ -1,5 +1,6 @@"));
    assert.ok(fileA.hunks[0].lines.includes("-two"));
    assert.ok(fileA.hunks[0].lines.includes("+TWO"));
    assert.ok(fileA.hunks[0].lines.includes("+six"));
    assert.equal(working.summary.filesChanged, 1);
    assert.equal(working.summary.insertions, 2);
    assert.equal(working.summary.deletions, 1);
    assert.equal(working.truncated, false);

    const staged = (await gitDiff({ staged: true })) as AnyRecord;
    assert.equal(staged.ok, true);
    assert.equal(staged.source.kind, "staged");
    assert.equal(staged.files.length, 1);
    assert.equal(staged.files[0].path, "src/b.txt");
    assert.equal(staged.files[0].additions, 1);
    assert.equal(staged.files[0].deletions, 0);

    const all = (await gitDiff({ ref: "HEAD" })) as AnyRecord;
    assert.equal(all.ok, true);
    assert.equal(all.source.kind, "ref");
    assert.equal(all.source.ref, "HEAD");
    assert.deepEqual(all.files.map((f: AnyRecord) => f.path), ["src/a.txt", "src/b.txt"]);
    assert.equal(all.summary.filesChanged, 2);
    assert.equal(all.summary.insertions, 3);
    assert.equal(all.summary.deletions, 1);

    const filtered = (await gitDiff({ ref: "HEAD", paths: ["src/b.txt"] })) as AnyRecord;
    assert.equal(filtered.ok, true);
    assert.deepEqual(filtered.source.paths, ["src/b.txt"]);
    assert.deepEqual(filtered.files.map((f: AnyRecord) => f.path), ["src/b.txt"]);

    const noContext = (await gitDiff({ staged: true, paths: ["src/b.txt"], contextLines: 0 })) as AnyRecord;
    assert.equal(noContext.ok, true);
    const noContextLines = noContext.files[0].hunks[0].lines as string[];
    assert.ok(noContextLines.every((line) => line.startsWith("+") || line.startsWith("-")));
    assert.ok(noContextLines.includes("+B-TWO"));

    const cappedFiles = (await gitDiff({ ref: "HEAD", maxFiles: 1 })) as AnyRecord;
    assert.equal(cappedFiles.ok, true);
    assert.equal(cappedFiles.files.length, 1);
    assert.equal(cappedFiles.summary.filesChanged, 2);
    assert.equal(cappedFiles.summary.filesReturned, 1);
    assert.equal(cappedFiles.summary.filesOmitted, 1);
    assert.equal(cappedFiles.truncated, true);
    assert.equal(cappedFiles.truncatedBy, "maxFiles");
    assert.ok(typeof cappedFiles.hint === "string");

    const badRef = (await gitDiff({ ref: "--stat" })) as AnyRecord;
    assert.equal(badRef.ok, false);
    assert.equal(badRef.error.code, "INVALID_INPUT");

    const badPath = (await gitDiff({ paths: ["../outside.txt"] })) as AnyRecord;
    assert.equal(badPath.ok, false);
    assert.equal(badPath.error.code, "PATH_OUTSIDE_PROJECT");
  });
});

Deno.test("git_diff handles renames, binary files and byte-budget truncation", async () => {
  await withTempDir(async (root) => {
    writeFile(root, "old.txt", "same content\nline two\n");
    writeFile(root, "bin.dat", new Uint8Array([1, 2, 0, 4]));
    writeFile(root, "big.txt", "");
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "Initial"], root);

    await gitOk(["mv", "old.txt", "new.txt"], root);
    const renamed = (await gitDiff({ staged: true })) as AnyRecord;
    assert.equal(renamed.ok, true);
    assert.equal(renamed.files.length, 1);
    assert.equal(renamed.files[0].path, "new.txt");
    assert.equal(renamed.files[0].oldPath, "old.txt");
    assert.equal(renamed.files[0].status, "renamed");
    assert.equal(renamed.files[0].additions, 0);
    assert.equal(renamed.files[0].deletions, 0);
    assert.deepEqual(renamed.files[0].hunks, []);

    writeFile(root, "bin.dat", new Uint8Array([1, 2, 0, 5, 6, 7]));
    const manyLines = Array.from({ length: 60 }, (_, i) => `changed line number ${i} ${"x".repeat(30)}`).join("\n") + "\n";
    writeFile(root, "big.txt", manyLines);

    const binary = (await gitDiff({ paths: ["bin.dat"] })) as AnyRecord;
    assert.equal(binary.ok, true);
    assert.equal(binary.files[0].path, "bin.dat");
    assert.equal(binary.files[0].binary, true);
    assert.deepEqual(binary.files[0].hunks, []);

    const budget = (await gitDiff({ paths: ["big.txt"], contextLines: 0, maxBytes: 1024 })) as AnyRecord;
    assert.equal(budget.ok, true);
    assert.equal(budget.truncated, true);
    assert.equal(budget.truncatedBy, "maxBytes");
    assert.equal(budget.files[0].additions, 60);
    assert.ok(typeof budget.hint === "string");
    const file = budget.files[0];
    const storedLines = file.hunks.reduce((sum: number, hunk: AnyRecord) => sum + hunk.lines.length, 0);
    assert.ok(storedLines < 60);
  });
});

Deno.test("git_log filters, paginates and git_show parses commit metadata and diff", async () => {
  await withTempDir(async (root) => {
    writeFile(root, "src/a.txt", "one\n");
    writeFile(root, "src/b.txt", "bee\n");
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "First commit"], root);
    const firstHash = await gitOk(["rev-parse", "HEAD"], root);

    writeFile(root, "src/a.txt", "one\ntwo\n");
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "Second commit"], root);

    writeFile(root, "src/b.txt", "bee\nsee\n");
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "Third commit", "-m", "Body line one\nBody line two"], root);
    const thirdHash = await gitOk(["rev-parse", "HEAD"], root);

    const log = (await gitLog({})) as AnyRecord;
    assert.equal(log.ok, true);
    assert.equal(log.ref, "HEAD");
    assert.equal(log.count, 3);
    assert.equal(log.hasMore, false);
    assert.equal(log.commits[0].subject, "Third commit");
    assert.equal(log.commits[0].hash, thirdHash);
    assert.equal(log.commits[0].author, "Test User");
    assert.ok(log.commits[0].shortHash.startsWith(thirdHash.slice(0, 7)));
    assert.ok(!Number.isNaN(Date.parse(log.commits[0].date)));
    assert.equal("body" in log.commits[0], false);

    const paged = (await gitLog({ limit: 2 })) as AnyRecord;
    assert.equal(paged.ok, true);
    assert.equal(paged.count, 2);
    assert.equal(paged.hasMore, true);
    assert.equal(paged.nextSkip, 2);

    const nextPage = (await gitLog({ limit: 2, skip: paged.nextSkip })) as AnyRecord;
    assert.equal(nextPage.ok, true);
    assert.equal(nextPage.count, 1);
    assert.equal(nextPage.hasMore, false);
    assert.equal(nextPage.commits[0].hash, firstHash);

    const byPath = (await gitLog({ path: "src/a.txt" })) as AnyRecord;
    assert.equal(byPath.ok, true);
    assert.deepEqual(byPath.commits.map((c: AnyRecord) => c.subject), [
      "Second commit",
      "First commit",
    ]);

    const byGrep = (await gitLog({ grep: "Second" })) as AnyRecord;
    assert.equal(byGrep.count, 1);
    assert.equal(byGrep.commits[0].subject, "Second commit");

    const withBody = (await gitLog({ limit: 1, includeBody: true })) as AnyRecord;
    assert.equal(withBody.ok, true);
    assert.ok(withBody.commits[0].body.includes("Body line one"));
    assert.ok(withBody.commits[0].body.includes("Body line two"));

    const noMatch = (await gitLog({ author: "Nobody" })) as AnyRecord;
    assert.equal(noMatch.ok, true);
    assert.equal(noMatch.count, 0);
    assert.equal(noMatch.hasMore, false);

    const show = (await gitShow({ ref: thirdHash })) as AnyRecord;
    assert.equal(show.ok, true);
    assert.equal(show.commit.hash, thirdHash);
    assert.equal(show.commit.subject, "Third commit");
    assert.ok(show.commit.body.includes("Body line one"));
    assert.equal(show.commit.parents.length, 1);
    assert.equal(show.files.length, 1);
    assert.equal(show.files[0].path, "src/b.txt");
    assert.equal(show.files[0].status, "modified");
    assert.equal(show.summary.insertions, 1);
    assert.equal(show.truncated, false);

    const metaOnly = (await gitShow({ ref: "HEAD", includePatch: false })) as AnyRecord;
    assert.equal(metaOnly.ok, true);
    assert.equal(metaOnly.commit.shortHash.length > 0, true);
    assert.equal("files" in metaOnly, false);

    const initialShow = (await gitShow({ ref: firstHash })) as AnyRecord;
    assert.equal(initialShow.ok, true);
    assert.deepEqual(initialShow.commit.parents, []);
    assert.deepEqual(
      initialShow.files.map((f: AnyRecord) => [f.path, f.status]).sort(),
      [["src/a.txt", "added"], ["src/b.txt", "added"]],
    );

    const showCapped = (await gitShow({ ref: "HEAD", maxBytes: 1024 })) as AnyRecord;
    assert.equal(showCapped.ok, true);

    const badRef = (await gitShow({ ref: "does-not-exist" })) as AnyRecord;
    assert.equal(badRef.ok, false);
    assert.equal(badRef.error.code, "REF_NOT_FOUND");

    const unsafeRef = (await gitShow({ ref: "--help" })) as AnyRecord;
    assert.equal(unsafeRef.ok, false);
    assert.equal(unsafeRef.error.code, "INVALID_INPUT");

    const unsafeLogRef = (await gitLog({ ref: "--all" })) as AnyRecord;
    assert.equal(unsafeLogRef.ok, false);
    assert.equal(unsafeLogRef.error.code, "INVALID_INPUT");
  });
});

Deno.test("git_blame attributes line ranges with deduplicated commit metadata", async () => {
  await withTempDir(async (root) => {
    writeFile(root, "src/file.ts", "line1\nline2\nline3\nline4\nline5\n");
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "Initial file"], root);

    await gitOk(["config", "user.name", "Bob"], root);
    writeFile(root, "src/file.ts", "line1\nline2\nline3-bob\nline4\nline5\n");
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "Update line 3"], root);

    writeFile(
      root,
      "src/file.ts",
      "line1\nline2\nline3-bob\nline4\nline5\nline6\nline7\nline8\nline9\nline10\n",
    );
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "Append tail"], root);

    const range = (await gitBlame({ path: "src/file.ts", startLine: 1, endLine: 4 })) as AnyRecord;
    assert.equal(range.ok, true);
    assert.equal(range.path, "src/file.ts");
    assert.equal(range.startLine, 1);
    assert.equal(range.endLine, 4);
    assert.equal(range.hasMore, false);
    assert.equal(range.lines.length, 4);
    assert.deepEqual(range.lines[0], { line: 1, hash: range.lines[0].hash, text: "line1" });
    assert.equal(range.lines[2].text, "line3-bob");
    assert.notEqual(range.lines[0].hash, range.lines[2].hash);
    assert.equal(range.lines[0].hash.length, 8);
    const firstInfo = range.commits[range.lines[0].hash];
    const thirdInfo = range.commits[range.lines[2].hash];
    assert.equal(firstInfo.author, "Test User");
    assert.equal(firstInfo.summary, "Initial file");
    assert.ok(!Number.isNaN(Date.parse(firstInfo.date)));
    assert.equal(thirdInfo.author, "Bob");
    assert.equal(thirdInfo.summary, "Update line 3");
    assert.equal(Object.keys(range.commits).length, 2);

    const page = (await gitBlame({ path: "src/file.ts", maxLines: 3 })) as AnyRecord;
    assert.equal(page.ok, true);
    assert.equal(page.lines.length, 3);
    assert.equal(page.endLine, 3);
    assert.equal(page.hasMore, true);
    assert.equal(page.nextStartLine, 4);

    const page2 = (await gitBlame({
      path: "src/file.ts",
      startLine: page.nextStartLine,
      maxLines: 3,
    })) as AnyRecord;
    assert.equal(page2.ok, true);
    assert.deepEqual(page2.lines.map((l: AnyRecord) => l.line), [4, 5, 6]);
    assert.equal(page2.hasMore, true);

    const clipped = (await gitBlame({ path: "src/file.ts", startLine: 1, endLine: 1, maxLineLength: 2 })) as AnyRecord;
    assert.equal(clipped.lines[0].text, "li...");

    const badRange = (await gitBlame({ path: "src/file.ts", startLine: 5, endLine: 2 })) as AnyRecord;
    assert.equal(badRange.ok, false);
    assert.equal(badRange.error.code, "INVALID_INPUT");

    const missing = (await gitBlame({ path: "src/nope.ts" })) as AnyRecord;
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "PATH_NOT_FOUND");

    const dir = (await gitBlame({ path: "src" })) as AnyRecord;
    assert.equal(dir.ok, false);
    assert.equal(dir.error.code, "NOT_A_FILE");

    const outside = (await gitBlame({ path: "../outside.txt" })) as AnyRecord;
    assert.equal(outside.ok, false);
    assert.equal(outside.error.code, "PATH_OUTSIDE_PROJECT");
  });
});

Deno.test("git_stage, git_unstage and git_commit enforce preconditions and guards", async () => {
  await withTempDir(async (root) => {
    writeFile(root, "base.txt", "base\n");
    writeFile(root, "other.txt", "other\n");
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "Initial"], root);
    const firstHead = await gitOk(["rev-parse", "HEAD"], root);

    writeFile(root, "other.txt", "other changed\n");
    await gitOk(["add", "."], root);
    await gitOk(["commit", "-q", "-m", "Second"], root);
    const headBefore = await gitOk(["rev-parse", "HEAD"], root);
    assert.notEqual(firstHead, headBefore);

    writeFile(root, "base.txt", "base changed\n");
    writeFile(root, "new.txt", "new\n");

    const nothing = (await gitCommit({ message: "No staged" })) as AnyRecord;
    assert.equal(nothing.ok, false);
    assert.equal(nothing.error.code, "NOTHING_STAGED");
    assert.ok(typeof nothing.error.hint === "string");

    const dryStage = (await gitStage({ paths: ["new.txt"], dryRun: true })) as AnyRecord;
    assert.equal(dryStage.ok, true);
    assert.equal(dryStage.dryRun, true);
    const stillUntracked = (await gitStatus({})) as AnyRecord;
    assert.ok(stillUntracked.untracked.includes("new.txt"));
    assert.equal(stillUntracked.counts.staged, 0);

    const stagedNew = (await gitStage({ paths: ["new.txt"] })) as AnyRecord;
    assert.equal(stagedNew.ok, true);
    assert.deepEqual(stagedNew.paths, ["new.txt"]);
    const afterStage = (await gitStatus({})) as AnyRecord;
    assert.deepEqual(afterStage.staged, [{ status: "A", path: "new.txt" }]);

    const unstaged = (await gitUnstage({ paths: ["new.txt"] })) as AnyRecord;
    assert.equal(unstaged.ok, true);
    assert.deepEqual(unstaged.paths, ["new.txt"]);
    const afterUnstage = (await gitStatus({})) as AnyRecord;
    assert.equal(afterUnstage.counts.staged, 0);
    assert.ok(afterUnstage.untracked.includes("new.txt"));
    assert.equal(readFile(root, "new.txt"), "new\n");

    await gitStage({ paths: ["base.txt", "new.txt"] });

    const mismatch = (await gitCommit({
      message: "Should fail",
      expectedHead: firstHead,
    })) as AnyRecord;
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.error.code, "HEAD_MISMATCH");
    assert.equal(mismatch.error.details.expectedHead, firstHead);
    assert.equal(mismatch.error.details.actualHead, headBefore);
    assert.equal(await gitOk(["rev-parse", "HEAD"], root), headBefore);

    const dryCommit = (await gitCommit({
      message: "Update base and add new",
      expectedHead: headBefore,
      dryRun: true,
    })) as AnyRecord;
    assert.equal(dryCommit.ok, true);
    assert.equal(dryCommit.dryRun, true);
    assert.equal(dryCommit.head, headBefore);
    assert.equal(dryCommit.branch, "main");
    assert.deepEqual(dryCommit.staged, ["base.txt", "new.txt"]);
    assert.equal(await gitOk(["rev-parse", "HEAD"], root), headBefore);

    const committed = (await gitCommit({
      message: "Update base and add new\n\nWith a body",
      expectedHead: headBefore,
    })) as AnyRecord;
    assert.equal(committed.ok, true);
    assert.equal(committed.dryRun, false);
    assert.equal(committed.branch, "main");
    assert.equal(committed.commit.subject, "Update base and add new");
    assert.equal(committed.commit.hash.length, 40);
    assert.ok(committed.commit.hash.startsWith(committed.commit.shortHash));
    assert.deepEqual(committed.filesCommitted, ["base.txt", "new.txt"]);
    assert.equal(await gitOk(["rev-parse", "HEAD"], root), committed.commit.hash);
    assert.equal((await gitStatus({})) instanceof Object, true);
    const postCommitStatus = (await gitStatus({})) as AnyRecord;
    assert.equal(postCommitStatus.clean, true);

    const emptyWithoutFlag = (await gitCommit({ message: "Empty" })) as AnyRecord;
    assert.equal(emptyWithoutFlag.ok, false);
    assert.equal(emptyWithoutFlag.error.code, "NOTHING_STAGED");

    const emptyWithFlag = (await gitCommit({
      message: "Empty commit",
      allowEmpty: true,
    })) as AnyRecord;
    assert.equal(emptyWithFlag.ok, true);
    assert.deepEqual(emptyWithFlag.filesCommitted, []);
    assert.ok(typeof emptyWithFlag.hint === "string");
    assert.equal(await gitOk(["rev-parse", "HEAD"], root), emptyWithFlag.commit.hash);

    const blankMessage = (await gitCommit({ message: "   \n  " })) as AnyRecord;
    assert.equal(blankMessage.ok, false);
    assert.equal(blankMessage.error.code, "INVALID_INPUT");

    const badPath = (await gitStage({ paths: ["../outside.txt"] })) as AnyRecord;
    assert.equal(badPath.ok, false);
    assert.equal(badPath.error.code, "PATH_OUTSIDE_PROJECT");

    const dashPath = (await gitStage({ paths: ["-A"] })) as AnyRecord;
    assert.equal(dashPath.ok, false);
    assert.equal(dashPath.error.code, "INVALID_PATH");

    const magicPath = (await gitStage({ paths: [":(glob)*"] })) as AnyRecord;
    assert.equal(magicPath.ok, false);
    assert.equal(magicPath.error.code, "INVALID_PATH");

    const absolutePath = (await gitStage({ paths: [path.join(root, "base.txt")] })) as AnyRecord;
    assert.equal(absolutePath.ok, false);
    assert.equal(absolutePath.error.code, "PATH_OUTSIDE_PROJECT");

    const missingPath = (await gitStage({ paths: ["does-not-exist.txt"] })) as AnyRecord;
    assert.equal(missingPath.ok, false);
    assert.equal(missingPath.error.code, "PATH_NOT_FOUND");

    const badRef = (await gitCommit({ message: "x", expectedHead: "--help" })) as AnyRecord;
    assert.equal(badRef.ok, false);
    assert.equal(badRef.error.code, "INVALID_INPUT");
  });
});

Deno.test("git_stage and git_commit work on an unborn branch and git_unstage uses rm --cached", async () => {
  await withTempDir(async (root) => {
    writeFile(root, "first.txt", "first\n");
    const staged = (await gitStage({ paths: ["first.txt"] })) as AnyRecord;
    assert.equal(staged.ok, true);

    const unstaged = (await gitUnstage({ paths: ["first.txt"] })) as AnyRecord;
    assert.equal(unstaged.ok, true);
    const status = (await gitStatus({})) as AnyRecord;
    assert.equal(status.counts.staged, 0);
    assert.ok(status.untracked.includes("first.txt"));

    await gitStage({ paths: ["first.txt"] });
    const dry = (await gitCommit({ message: "Initial commit", dryRun: true })) as AnyRecord;
    assert.equal(dry.ok, true);
    assert.equal(dry.head, null);
    assert.deepEqual(dry.staged, ["first.txt"]);

    const committed = (await gitCommit({ message: "Initial commit" })) as AnyRecord;
    assert.equal(committed.ok, true);
    assert.deepEqual(committed.filesCommitted, ["first.txt"]);
    assert.equal(await gitOk(["rev-parse", "HEAD"], root), committed.commit.hash);
  });
});
