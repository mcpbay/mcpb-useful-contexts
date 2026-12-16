---
name: workflows
description: "Concrete call sequences for reviewing changes, inspecting commits, tracing code with blame, and staging/committing safely. Read after CONCEPT for end-to-end recipes."
title: Workflows
mimeType: text/markdown
tags: [read, write, history, diff, blame]
---

# Workflows

## 1. Understand the working tree

```json
{}
```

Call `git_status`. Check `clean` and `counts` first; only inspect lists you need. If `truncated` is true, counts are still complete.

Typical response (abridged):

```json
{
  "ok": true,
  "branch": { "name": "main", "detached": false, "oid": "3a219ac8..." },
  "clean": false,
  "counts": { "staged": 1, "unstaged": 1, "untracked": 1, "conflicted": 0 },
  "staged": [{ "status": "M", "path": "src/a.ts" }],
  "unstaged": [{ "status": "M", "path": "src/a.ts" }],
  "untracked": ["notes.txt"],
  "conflicted": [],
  "truncated": false
}
```

## 2. Review changes cheaply

- Unstaged changes: `{ "staged": false }` or just `{}`.
- Staged changes: `{ "staged": true }`.
- All local changes vs HEAD: `{ "ref": "HEAD" }`.
- Branch changes vs main: `{ "ref": "main..HEAD" }`.
- One directory: `{ "paths": ["src/auth"] }`.

Start with default `contextLines: 3`; if `truncatedBy` is `"maxBytes"`, either narrow with `paths` or reduce `contextLines`:

```json
{ "staged": true, "paths": ["src/a.ts"], "contextLines": 1 }
```

If `truncatedBy` is `"maxFiles"`, `summary.filesChanged` tells the full count; narrow `paths` to inspect specific files.

## 3. Inspect recent history and a specific commit

List ten recent commits touching a file:

```json
{ "path": "src/a.ts", "limit": 10 }
```

Page older commits with `{ "path": "src/a.ts", "limit": 10, "skip": 10 }` when `hasMore` is true (or use `nextSkip` directly).

Show a commit with its structured diff:

```json
{ "ref": "3a219ac" }
```

For large commits, use `git_diff` with the commit range and a path filter instead of raising `maxBytes`:

```json
{ "ref": "3a219ac^..3a219ac", "paths": ["src/parser.ts"], "contextLines": 2 }
```

Metadata only (no patch): `{ "ref": "3a219ac", "includePatch": false }`.

## 4. Trace why a block exists

Blame a small range around the lines found by search:

```json
{ "path": "src/auth.ts", "startLine": 40, "endLine": 55 }
```

Read `lines` and look up their `hash` in `commits` for author/date/summary. If `hasMore` is true (range taken from `maxLines`), continue with `startLine: nextStartLine`. Ignore formatting-only commits with `{ "ignoreWhitespace": true }`.

## 5. Stage and commit safely

1. Check state and record HEAD:

```json
{}
```

2. Optionally validate staging:

```json
{ "paths": ["src/a.ts", "src/b.ts"], "dryRun": true }
```

3. Stage exactly the intended files:

```json
{ "paths": ["src/a.ts", "src/b.ts"] }
```

4. Review the staged diff:

```json
{ "staged": true }
```

5. Validate commit preconditions without committing:

```json
{ "message": "Fix parser edge case", "expectedHead": "<branch.oid from step 1>", "dryRun": true }
```

6. Commit with the guard:

```json
{ "message": "Fix parser edge case", "expectedHead": "<branch.oid from step 1>" }
```

If it fails with `HEAD_MISMATCH`, re-run `git_status`, confirm the new HEAD, and retry only if the user still wants the commit.

## 6. Unstage a mistaken file

```json
{ "paths": ["src/b.ts"] }
```

The working tree keeps its changes; only the index entry is restored.

## 7. Common mistakes

- Passing raw git flags (`"--stat"`, `"--all"`) as `ref`: rejected with `INVALID_INPUT`. Use the tool's own options (`limit`, `skip`, `staged`, `paths`).
- Using `path`/`paths` with globs: these are plain paths, not globs. Use `code-search` for glob discovery first.
- Calling `git_commit` with nothing staged: returns `NOTHING_STAGED`; stage with `git_stage` first.
- Expecting `git_show` to accept ranges: resolve ranges with `git_diff` `ref: "a..b"`.
- Reading only `files` after truncation: use `summary` for complete counts and stats.
