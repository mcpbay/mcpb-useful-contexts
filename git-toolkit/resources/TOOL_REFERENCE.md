---
name: tool_reference
description: "Compact argument, default, response and error-code lookup for all eight git_* tools. Read after CONCEPT when you need exact option names and defaults."
title: Tool Reference
mimeType: text/markdown
tags: [read, write, history, diff, blame]
---

# Tool Reference

All tools are async and return either `{ ok: true, ... }` or `{ ok: false, error: { code, message, details?, hint? } }`. Refs must not start with `-`; paths are project-relative plain paths.

## `git_status`

| Argument | Default | Notes |
|---|---|---|
| `includeUntracked` | `true` | `false` passes `--untracked-files=no` |
| `limit` | `100` | 1–1000 entries per status list; counts remain complete |

Returns `branch`, `clean`, `counts`, `staged`, `unstaged`, `untracked`, `conflicted`, `truncated`, optional `hint`.

errors: `NOT_A_GIT_REPO`, `NOT_A_WORK_TREE`, `GIT_NOT_AVAILABLE`, `GIT_ERROR`.

## `git_diff`

| Argument | Default | Notes |
|---|---|---|
| `staged` | `false` | Diff index vs HEAD |
| `ref` | — | Revision/range passed to git diff (e.g. `HEAD`, `HEAD~1`, `main..HEAD`) |
| `paths` | — | Plain project-relative paths limiting the diff |
| `contextLines` | `3` | 0–10 |
| `maxFiles` | `30` | 1–200 files included |
| `maxBytes` | `32768` | 1024–262144 approximate hunk-line budget |

Returns `source`, `files`, `summary`, `truncated`, optional `truncatedBy` (`maxFiles` | `maxBytes`) and `hint`.

Each file: `{ path, oldPath?, status, binary?, additions, deletions, hunks: [{ header, lines, linesOmitted? }], hunksOmitted? }`.

Errors: `NOT_A_GIT_REPO`, `REF_NOT_FOUND`, `PATH_NOT_FOUND`, `INVALID_INPUT`, `INVALID_PATH`, `PATH_OUTSIDE_PROJECT`.

## `git_log`

| Argument | Default | Notes |
|---|---|---|
| `ref` | `"HEAD"` | Revision to walk |
| `path` | — | Limit to commits touching path |
| `author` | — | `--author` |
| `since` / `until` | — | `--since` / `--until` |
| `grep` | — | `--grep` message filter |
| `skip` | `0` | 0–100000 |
| `limit` | `10` | 1–100 |
| `includeBody` | `false` | Include clipped body (2000 chars) when non-empty |

Returns `ref`, `skip`, `count`, `hasMore`, `commits`, optional `path` and `nextSkip`. Commit fields: `hash`, `shortHash`, `author`, `date` (ISO 8601), `subject`, optional `body`.

Errors: `NOT_A_GIT_REPO`, `REF_NOT_FOUND`, `INVALID_INPUT`, `INVALID_PATH`, `PATH_OUTSIDE_PROJECT`.

## `git_show`

| Argument | Default | Notes |
|---|---|---|
| `ref` | required | Resolved to a commit (`REF_NOT_FOUND` otherwise) |
| `includePatch` | `true` | `false` omits files/summary |
| `contextLines` | `3` | 0–10 |
| `maxFiles` | `30` | 1–200 |
| `maxBytes` | `32768` | 1024–262144 |

Returns `commit` (`hash`, `shortHash`, `author`, `date`, `parents`, `subject`, optional `body`) and, when `includePatch` is true, `files`, `summary`, `truncated`, optional `truncatedBy` and `hint`.

Errors: `NOT_A_GIT_REPO`, `REF_NOT_FOUND`, `INVALID_INPUT`.

## `git_blame`

| Argument | Default | Notes |
|---|---|---|
| `path` | required | Must exist inside the project, not a symlink |
| `startLine` | `1` | 1-based |
| `endLine` | — | Inclusive; must be >= `startLine`; capped at `startLine + maxLines - 1` |
| `maxLines` | `60` | 1–200 |
| `ignoreWhitespace` | `false` | git blame `-w` |
| `maxLineLength` | `300` | 1–2000 |

Returns `path`, `startLine`, `endLine`, `hasMore`, `commits`, `lines`, optional `nextStartLine` and `hint`. `lines` entries: `{ line, hash, text }` (hash is 8 chars). `commits[hash]`: `{ author, date, summary }`.

Errors: `NOT_A_GIT_REPO`, `PATH_NOT_FOUND`, `NOT_A_FILE`, `SYMLINK_NOT_ALLOWED`, `PATH_OUTSIDE_PROJECT`, `INVALID_INPUT`.

## `git_stage`

| Argument | Default | Notes |
|---|---|---|
| `paths` | required | Non-empty array of project-relative paths (`.` allowed) |
| `dryRun` | `false` | `git add --dry-run` |

Returns `dryRun`, `paths`, `hint`. Errors: `NOT_A_GIT_REPO`, `PATH_NOT_FOUND`, `INVALID_INPUT`, `INVALID_PATH`, `PATH_OUTSIDE_PROJECT`, `GIT_ERROR`.

## `git_unstage`

| Argument | Default | Notes |
|---|---|---|
| `paths` | required | Non-empty array of project-relative paths (`.` allowed) |

Returns `paths`, `hint`. Errors: `NOT_A_GIT_REPO`, `GIT_NOT_SUPPORTED`, `PATH_NOT_FOUND`, `INVALID_INPUT`, `INVALID_PATH`, `PATH_OUTSIDE_PROJECT`, `GIT_ERROR`.

## `git_commit`

| Argument | Default | Notes |
|---|---|---|
| `message` | required | 1–5000 chars, non-whitespace |
| `expectedHead` | — | Ref/hash that must equal current HEAD |
| `dryRun` | `false` | Validate preconditions without committing |
| `skipHooks` | `false` | Pass `--no-verify` |
| `allowEmpty` | `false` | Pass `--allow-empty` |

Dry run returns `dryRun: true`, `branch`, `head`, `staged`, `message`, `hint`. Success returns `dryRun: false`, `branch`, `commit` (`hash`, `shortHash`, `subject`), `filesCommitted`, optional `hint`.

Errors: `NOT_A_GIT_REPO`, `NOT_A_WORK_TREE`, `REF_NOT_FOUND`, `HEAD_MISMATCH`, `UNMERGED_PATHS`, `NOTHING_STAGED`, `GIT_IDENTITY_MISSING`, `COMMIT_HOOK_FAILED`, `INVALID_INPUT`, `GIT_ERROR`.
