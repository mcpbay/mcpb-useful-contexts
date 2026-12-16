---
name: diff_and_history
description: "Status codes, structured diff schema, truncation and stat semantics, log/show commit fields and blame format. Read after CONCEPT and before using git_status, git_diff, git_log, git_show or git_blame."
title: Diff and History
mimeType: text/markdown
tags: [read, diff, history, blame]
---

# Diff and History

## `git_status`

Parsed from `git status --porcelain=v2 --branch -z`.

```json
{
  "ok": true,
  "branch": { "name": "main", "detached": false, "oid": "3a219ac8...", "upstream": "origin/main", "ahead": 1, "behind": 0 },
  "clean": false,
  "counts": { "staged": 1, "unstaged": 1, "untracked": 1, "conflicted": 0 },
  "staged": [{ "status": "M", "path": "src/a.ts" }],
  "unstaged": [{ "status": "M", "path": "src/a.ts" }],
  "untracked": ["notes.txt"],
  "conflicted": [],
  "truncated": false
}
```

- `branch.oid` is `null` on an unborn branch (no commits yet). `branch.name` is `null` when detached (`branch.detached: true`).
- `branch.upstream`, `ahead` and `behind` appear only when an upstream branch is configured.
- Entry `status` letters are git porcelain codes: `M` modified, `A` added, `D` deleted, `R` renamed, `C` copied, `T` type changed, and two-letter conflict codes (e.g. `UU`, `AA`) for `conflicted`.
- Rename/copy entries include `origPath`.
- `staged` entries come from the index column (X); `unstaged` entries from the worktree column (Y). A file modified in both appears in both lists.
- `untracked` is a plain string array; untracked directories are collapsed by git unless git config says otherwise.
- `limit` caps each list, but `counts` is always complete. `truncated` is true if any list was capped.

## `git_diff`

Arguments: `staged`, `ref`, `paths`, `contextLines` (0–10, default 3), `maxFiles` (default 30), `maxBytes` (default 32768).

| `staged` | `ref` | Comparison |
|---|---|---|
| false | — | working tree vs index (unstaged changes) |
| true | — | index vs HEAD (staged changes) |
| false | given | working tree vs `ref` (e.g. `HEAD` shows all local changes; `main..HEAD` shows branch changes) |
| true | given | index vs `ref` |

Response:

```json
{
  "ok": true,
  "source": { "kind": "staged", "contextLines": 3, "paths": ["src"] },
  "files": [
    {
      "path": "src/a.ts",
      "status": "modified",
      "additions": 2,
      "deletions": 1,
      "hunks": [
        {
          "header": "@@ -1,4 +1,5 @@",
          "lines": [" const x = 1;", "-const y = 2;", "+const y = 3;", "+const z = 4;", " export { x, y };"]
        }
      ]
    }
  ],
  "summary": { "filesChanged": 1, "filesReturned": 1, "filesOmitted": 0, "insertions": 2, "deletions": 1 },
  "truncated": false
}
```

- `files[].status`: `added`, `modified`, `deleted`, `renamed` (with `oldPath`) or `copied` (with `oldPath`).
- `files[].binary: true` for binary files; they have no hunks.
- `hunks[].lines` are raw unified-diff lines with their prefix: `" "` context, `"+"` added, `"-"` removed (and `"\ No newline at end of file"` when present).
- `additions`/`deletions` and `summary` are computed from the **full** diff, even when hunks or files are omitted. `summary.filesChanged` is the total changed file count.
- **Truncation:** `truncated` is true when `maxFiles` or `maxBytes` omitted content. `truncatedBy` is `"maxFiles"` (files beyond the cap omitted; `summary.filesOmitted > 0`) or `"maxBytes"` (hunk line budget exhausted: a hunk may have `linesOmitted`, and a file may have `hunksOmitted`). A `hint` explains how to narrow.
- An empty diff returns `files: []`, all-zero summary, `truncated: false`.

## `git_log`

Arguments: `ref` (default `HEAD`), `path`, `author`, `since`, `until`, `grep`, `skip` (default 0), `limit` (default 10), `includeBody` (default false).

```json
{
  "ok": true,
  "ref": "HEAD",
  "skip": 0,
  "count": 2,
  "hasMore": true,
  "nextSkip": 2,
  "commits": [
    { "hash": "3a219ac8...", "shortHash": "3a219ac", "author": "Ana", "date": "2026-01-15T10:20:30+00:00", "subject": "Add parser" }
  ]
}
```

- `includeBody: true` adds `body` when non-empty, clipped to 2000 characters.
- The tool fetches `limit + 1` commits to determine `hasMore` accurately. When true, call again with `skip: nextSkip`.
- `path` limits history to commits touching that file or directory (renames may affect history as usual in git).
- `author`, `grep` map to `--author` / `--grep`; `since`/`until` map to `--since` / `--until`.

## `git_show`

Arguments: `ref` (required), `includePatch` (default true), `contextLines`, `maxFiles`, `maxBytes`.

```json
{
  "ok": true,
  "commit": {
    "hash": "3a219ac8...",
    "shortHash": "3a219ac",
    "author": "Ana",
    "date": "2026-01-15T10:20:30+00:00",
    "parents": ["1b2c3d..."],
    "subject": "Add parser",
    "body": "Optional body (clipped to 2000 characters)"
  },
  "files": [],
  "summary": { "filesChanged": 0, "filesReturned": 0, "filesOmitted": 0, "insertions": 0, "deletions": 0 },
  "truncated": false
}
```

- `ref` is resolved to a commit first (`REF_NOT_FOUND` if not a commit). Ranges are not accepted here; use `git_diff` with `ref: "a..b"` for ranges.
- `includePatch: false` omits `files`, `summary`, `truncated` and returns only `commit`.
- Merge commits show the default `git show` patch behavior (may be empty without conflict resolution); for a first-parent diff use `git_diff` with `ref: "<merge>^1..<merge>"`.
- `files`/`summary`/`truncated`/`truncatedBy` follow the same rules and limits as `git_diff`.

## `git_blame`

Arguments: `path` (required), `startLine` (default 1), `endLine`, `maxLines` (default 60, max 200), `ignoreWhitespace` (default false), `maxLineLength` (default 300).

```json
{
  "ok": true,
  "path": "src/a.ts",
  "startLine": 10,
  "endLine": 12,
  "hasMore": true,
  "nextStartLine": 13,
  "commits": {
    "3a219ac8": { "author": "Ana", "date": "2026-01-15T10:20:30.000Z", "summary": "Add parser" }
  },
  "lines": [
    { "line": 10, "hash": "3a219ac8", "text": "export function parse() {" }
  ]
}
```

- `lines[].hash` is an 8-character commit hash key into `commits` (deduplicated metadata saves tokens when the same commit owns many lines).
- `endLine` is inclusive. When `endLine` is omitted, at most `maxLines` lines are returned; if that cap is reached, `hasMore` is true and `nextStartLine` continues the range. When `endLine` is provided it is capped at `startLine + maxLines - 1` and `hasMore` is false.
- `ignoreWhitespace: true` passes `-w` to git blame.
- `commits[hash].summary` is clipped to 200 characters; `lines[].text` to `maxLineLength`.
- Uncommitted lines use the all-zero commit hash (`00000000`) and git's "Not Committed Yet" author.
