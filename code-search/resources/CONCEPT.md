---
name: concept
description: "Core concepts of the code search context: purpose, the four tools, bounds and pagination, error envelope and project-relative paths. Read this first before using any tool."
title: Concept
mimeType: text/markdown
tags: [search, files, read, overview]
---

# Code Search Context — Concept

## Purpose

Exploring a codebase by reading whole files, running raw `grep`/`glob` and parsing outputs costs tokens and context. This context returns **compact, bounded, deterministic** answers:

- what kind of project this is and how to run it (`project_overview`);
- which files exist (`list_files`);
- where a pattern appears, with exact line/column (`search_text`);
- only the lines you need from a file (`file_slice`).

Every tool returns the uniform envelope:

```json
{ "ok": true, "...": "payload" }
```

or on failure:

```json
{ "ok": false, "error": { "code": "PATH_NOT_FOUND", "message": "...", "hint": "..." } }
```

## The four tools

| Tool | Purpose | Tags |
|---|---|---|
| `project_overview` | Stack, package managers, top-level entries, notable files, scripts, dependencies | `overview` |
| `list_files` | Sorted project-relative file paths with globs and pagination | `files` |
| `search_text` | Regex/literal line search grouped by file, bounded output | `search` |
| `file_slice` | Line range reader with line numbers | `files`, `read` |

## Bounds and pagination

- `search_text` caps matches by `maxMatches` (default 50), per-file matches by `maxMatchesPerFile` (default 20) and approximate serialized output by `maxBytes` (default 32 KiB). Long lines are clipped around the match (`maxLineLength`, default 240).
- When more matches exist, `search_text` returns `truncated: true` and an opaque `nextCursor`. Pass the **same arguments** plus `cursor` to continue. Never manufacture a cursor.
- `file_slice` returns `totalLines`, `hasMore` and `nextStartLine` when lines remain.
- `list_files` returns `total`, `count`, `offset`, `limit` and `hasMore`.
- `project_overview` bounds `scripts` (100), top-level entries (200 per kind) and dependencies (`maxDependencies`, default 100), setting `truncated` / `dependenciesTruncated` when capped.

Truncation is intentional: refine filters (`path`, `include`, `exclude`, `contextLines`, narrower ranges) rather than requesting larger pages.

## Paths and safety

- All paths are project-relative (forward slashes recommended). Absolute paths inside the project and `file://` URIs are accepted; paths outside the project, symlinks and `..` escapes are rejected.
- Files and directories matched by `.gitignore` (root and nested files, when present) are ignored by every tool: `project_overview` hides them, `list_files` and `search_text` skip them, and explicit ignored paths in `list_files`, `search_text` or `file_slice` fail with `GITIGNORED_PATH`. Standard gitignore syntax is supported (`#` comments, `!` negation, trailing `/` for directories, anchored paths, basename patterns, `**` and character classes). As in git, a file inside an ignored directory cannot be re-included.
- `search_text` and `list_files` skip common generated/vendored directories by default (see `SEARCH_AND_GLOBS`). Pass `useDefaultExcludes: false` to include them; `.gitignore` rules still apply.
- Binary files (NUL byte in the first 8 KiB) and files larger than 2 MiB are skipped by `search_text`; skipped counts appear under `skipped` when non-zero.
- `file_slice` refuses files larger than 10 MiB (`FILE_TOO_LARGE`).

## Common error codes

| Code | Meaning |
|---|---|
| `INVALID_INPUT` | Invalid argument types, ranges or glob patterns |
| `INVALID_PATTERN` | `search_text.pattern` is not a valid regular expression |
| `INVALID_CURSOR` | `cursor` was not returned by a previous call |
| `INVALID_PATH` | Empty path, null byte, root passed where a file is required, or malformed `file://` URI |
| `PATH_OUTSIDE_PROJECT` | Path escapes the project lexically or through a symlink |
| `PATH_NOT_FOUND` | Target does not exist |
| `NOT_A_FILE` / `NOT_A_DIRECTORY` | Target has the wrong kind for the tool |
| `SYMLINK_NOT_ALLOWED` | Target itself is a symbolic link |
| `GITIGNORED_PATH` | Target path is ignored by a project `.gitignore` file |
| `FILE_TOO_LARGE` | `file_slice` target exceeds 10 MiB |
| `FILE_IO_ERROR` | Filesystem access failed |
