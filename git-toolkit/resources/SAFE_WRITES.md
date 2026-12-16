---
name: safe_writes
description: "Guardrails and semantics for git_stage, git_unstage and git_commit: dryRun, expectedHead, path validation, hooks, identity errors and recovery hints. Read after CONCEPT and before using any write tool."
title: Safe Writes
mimeType: text/markdown
tags: [write]
---

# Safe Writes

## Principles

1. **Explicit paths only:** write tools accept plain project-relative paths validated by the context. Absolute paths, `..`, options starting with `-` and `:` pathspec magic are rejected. Paths are always passed to git after `--`.
2. **Read before write:** call `git_status` and `git_diff staged: true` to confirm exactly what is staged before committing.
3. **Dry runs first when unsure:** `git_stage` and `git_commit` support `dryRun: true`.
4. **Concurrency guard:** pass `expectedHead` to `git_commit` when you know the HEAD hash from `git_status` (`branch.oid`) or `git_log`. If HEAD moved, the commit is refused with `HEAD_MISMATCH` and nothing changes.
5. **No destructive or remote operations:** this context never pushes, pulls, resets, rebases, checks out branches or forces anything.

## `git_stage`

Arguments: `paths` (required non-empty string array), `dryRun` (default false).

- Runs `git add [--dry-run] -- <paths>`.
- Stages modifications, additions and deletions of tracked files; paths may be files or directories, and `"."` stages the whole project (use deliberately).
- Nonexistent paths fail with `PATH_NOT_FOUND`.
- Success:

```json
{ "ok": true, "dryRun": false, "paths": ["src/a.ts"], "hint": "Paths staged. Review with git_diff staged=true or git_status, then commit with git_commit." }
```

## `git_unstage`

Arguments: `paths` (required non-empty string array).

- When HEAD exists: runs `git restore --staged -- <paths>`.
- On an unborn branch (no commits yet): runs `git rm --cached --quiet -- <paths>` because `git restore --staged` requires HEAD.
- The working tree is never modified.
- Success: `{ "ok": true, "paths": ["src/a.ts"], "hint": "..." }`.
- If git is older than 2.23 and lacks `git restore`, expect `GIT_NOT_SUPPORTED`.

## `git_commit`

Arguments: `message` (required, 1–5000 chars, non-whitespace), `expectedHead`, `dryRun`, `skipHooks` (default false), `allowEmpty` (default false).

### Preconditions checked before committing

1. Directory is inside a git working tree (`NOT_A_GIT_REPO` / `NOT_A_WORK_TREE`).
2. If `expectedHead` is given: resolve it to a commit and compare with current HEAD; mismatch -> `HEAD_MISMATCH` with `details.expectedHead` and `details.actualHead`.
3. No unmerged index entries (`git ls-files --unmerged`) -> otherwise `UNMERGED_PATHS` with the conflicting paths.
4. Staged changes exist (`git diff --cached --name-only -z`) unless `allowEmpty: true` -> otherwise `NOTHING_STAGED`.

### `dryRun: true`

Returns without running `git commit`:

```json
{
  "ok": true,
  "dryRun": true,
  "branch": "main",
  "head": "3a219ac8...",
  "staged": ["src/a.ts"],
  "message": "Add parser",
  "hint": "Dry run only: nothing was committed. Call git_commit without dryRun to commit these staged files."
}
```

### Real commit

- Runs `git commit -m <message> [--no-verify] [--allow-empty]`.
- Hooks **run by default** (`pre-commit`, `commit-msg`, etc.). If a hook rejects the commit, the tool returns `COMMIT_HOOK_FAILED` with git stderr in `details`. Set `skipHooks: true` only when skipping hooks is acceptable.
- If git has no author/committer identity configured, the tool returns `GIT_IDENTITY_MISSING`; configure `git config user.name` and `git config user.email` first.
- Success:

```json
{
  "ok": true,
  "dryRun": false,
  "branch": "main",
  "commit": { "hash": "9f8e7d6c...", "shortHash": "9f8e7d6", "subject": "Add parser" },
  "filesCommitted": ["src/a.ts"]
}
```

- `filesCommitted` is the list of staged files included in the commit (empty only for an empty commit with `allowEmpty: true`).
- Signing configuration (`commit.gpgsign`) is left untouched; if signing prompts interactively the tool may time out.

### Recovery hints

| Error | Recovery |
|---|---|
| `NOTHING_STAGED` | Stage intended paths with `git_stage`, then commit again; or use `allowEmpty: true` intentionally |
| `HEAD_MISMATCH` | Re-read `git_status`/`git_log`, confirm current HEAD, retry with the fresh hash if appropriate |
| `UNMERGED_PATHS` | Resolve conflicts, stage resolved files with `git_stage`, then commit |
| `GIT_IDENTITY_MISSING` | Configure `user.name` and `user.email` in git config |
| `COMMIT_HOOK_FAILED` | Fix the hook failure, or retry with `skipHooks: true` if appropriate |
