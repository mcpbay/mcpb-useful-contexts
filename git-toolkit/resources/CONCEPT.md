---
name: concept
description: "Core concepts of the git toolkit: purpose, tool groups, output bounds, ref/path safety, uniform error envelope and repository requirements. Read this first before using any tool."
title: Concept
mimeType: text/markdown
tags: [read, write, history, diff, blame]
---

# Git Toolkit Context — Concept

## Purpose

Raw git commands produce verbose, locale-dependent and unbounded output (`git status` long form, full `git diff`, `git log` with decorations, porcelain blame with dozens of metadata lines per line). This context exposes **structured, bounded, deterministic** git operations:

- **Read:** `git_status`, `git_diff`, `git_log`, `git_show`, `git_blame`
- **Write:** `git_stage`, `git_unstage`, `git_commit`

All tools run the local `git` executable in the current project directory (no network operations; no push/pull/fetch/rebase/reset). Every tool returns the uniform envelope:

```json
{ "ok": true, "...": "payload" }
```

or on failure:

```json
{ "ok": false, "error": { "code": "REF_NOT_FOUND", "message": "...", "details": {}, "hint": "..." } }
```

## Repository requirements

- The project directory must be inside a git working tree. Otherwise tools fail with `NOT_A_GIT_REPO` (or `NOT_A_WORK_TREE` for bare repositories).
- `git` must be installed and permitted by the context (`allowedExecutables: ["git"]`). Missing permission/executable yields `GIT_NOT_AVAILABLE`.
- No network access is requested or used.
- Paths are interpreted as project-relative by git (tools run from the project root).

## Output bounds

| Tool | Bounds | Truncation signals |
|---|---|---|
| `git_status` | `limit` entries per list (default 100, max 1000); counts always complete | `truncated: true` + `hint` |
| `git_diff` | `maxFiles` (default 30), `maxBytes` hunk-line budget (default 32 KiB), `contextLines` (default 3, max 10) | `truncated`, `truncatedBy` (`"maxFiles"` / `"maxBytes"`), `hint`; `summary` covers the full diff |
| `git_show` | same as `git_diff` via `maxFiles`, `maxBytes`, `contextLines` | same |
| `git_log` | `limit` (default 10, max 100), `skip`; body clipped at 2000 chars | `hasMore`, `nextSkip` |
| `git_blame` | `maxLines` (default 60, max 200), `maxLineLength` (default 300) | `hasMore`, `nextStartLine`, `hint` |

Prefer narrowing (`paths`, `ref`, smaller `contextLines`, specific line ranges) over raising limits.

## Ref and path safety

- **Refs** (`ref`, `expectedHead`) must not start with `-`, contain whitespace/null bytes, or exceed 500 characters (`INVALID_INPUT`). Safe revision expressions such as `HEAD`, `main`, `a1b2c3d`, `HEAD~2`, `main..HEAD` are passed as single arguments to git; no shell is involved.
- **Paths** (`paths`, `path`) must be project-relative plain paths: no absolute paths or drive letters (`PATH_OUTSIDE_PROJECT`), no `..` segments (`PATH_OUTSIDE_PROJECT`), no leading `-`, no `:` pathspec magic (`INVALID_PATH`). Backslashes are normalized to `/`; `./` and duplicate slashes are removed. `"."` is accepted only where documented (`git_stage`, `git_unstage`, `git_diff`, `git_log`).
- `git_blame` resolves its file path first and rejects symlinks and targets outside the project (`SYMLINK_NOT_ALLOWED`, `PATH_OUTSIDE_PROJECT`, `PATH_NOT_FOUND`, `NOT_A_FILE`).

## Git hardening

- Commands run with `--no-optional-locks` and `-c core.quotepath=false` so status/diff checks do not take optional index locks and non-ASCII paths stay readable.
- `git_diff` and `git_show` pass `--no-color`, `--no-ext-diff`, `--no-textconv` and `--find-renames` to avoid color codes, external diff drivers and textconv filters.
- Environment variables and global git config are not modified.

## Error codes

| Code | Meaning |
|---|---|
| `NOT_A_GIT_REPO` | Directory is not inside a git repository |
| `NOT_A_WORK_TREE` | Repository is bare / has no working tree |
| `GIT_NOT_AVAILABLE` | git executable missing or `--allow-run=git` not granted |
| `GIT_NOT_SUPPORTED` | Installed git lacks a subcommand/option (e.g. older git for `git restore`) |
| `GIT_ERROR` | Any other git failure; `details.stderr` has clipped output |
| `REF_NOT_FOUND` | A revision could not be resolved to a commit |
| `PATH_NOT_FOUND` | A path did not match files known to git / is missing |
| `HEAD_MISMATCH` | `git_commit.expectedHead` does not match current HEAD |
| `NOTHING_STAGED` | Commit attempted with nothing staged and `allowEmpty` not set |
| `UNMERGED_PATHS` | Commit attempted with unresolved merge conflicts |
| `GIT_IDENTITY_MISSING` | git author/committer identity is not configured |
| `COMMIT_HOOK_FAILED` | A git hook rejected or failed the commit |
| `INVALID_INPUT` | Invalid arguments, ranges or ref format |
| `INVALID_PATH` / `PATH_OUTSIDE_PROJECT` / `NOT_A_FILE` / `SYMLINK_NOT_ALLOWED` / `FILE_TOO_LARGE` | Path validation failures |
