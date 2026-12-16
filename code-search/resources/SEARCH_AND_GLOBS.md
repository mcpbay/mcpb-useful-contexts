---
name: search_and_globs
description: "Glob syntax, default excluded directories, regex/literal search rules, result fields, cursor pagination and truncation for search_text, list_files and file_slice. Read after CONCEPT and before using search_text or list_files."
title: Search and Globs
mimeType: text/markdown
tags: [search, files]
---

# Search and Globs

## Pattern syntax (`search_text.pattern`)

- By default `pattern` is a **JavaScript regular expression without slashes**, matched line by line. Examples: `function\s+\w+`, `TODO|FIXME`, `import .* from`.
- Set `literal: true` to search for the exact string (regex metacharacters are escaped automatically).
- `caseSensitive` defaults to `true`; set `false` for case-insensitive matching.
- Matching is per line (no multi-line matches). A zero-length match is reported once per position and does not loop.
- Invalid regexes fail with `INVALID_PATTERN`; pass `literal: true` or fix the syntax.
- Maximum pattern length is 2000 characters.

## Match entries

Each file group has `{ "path": "src/a.ts", "matches": [...] }`. Each match contains:

| Field | Meaning |
|---|---|
| `line` | 1-based line number |
| `column` | 1-based column of the match start in the original line |
| `text` | The line, clipped around the match when longer than `maxLineLength` (clipping adds `...` and preserves the match) |
| `before` / `after` | Present only when `contextLines > 0`: up to N clipped lines before/after the match |

`search_text` returns `filesScanned` (files actually read), `filesWithMatches`, `matchCount` (matches returned in this page), `matches`, `truncated` and, when more matches exist, `nextCursor` + `hint`. `skipped` reports `{ binary, large }` counts when non-zero.

## Cursor pagination

`nextCursor` is opaque. Continue with the **same arguments** plus `cursor`:

```json
{ "pattern": "TODO", "path": "src", "include": ["**/*.ts"], "maxMatches": 50 }
{ "pattern": "TODO", "path": "src", "include": ["**/*.ts"], "maxMatches": 50, "cursor": "<nextCursor>" }
```

The cursor counts matches in deterministic order (sorted file paths, line order, left-to-right within a line). If files change between calls, results may shift; re-run without `cursor` to start over.

## Glob patterns (`include`, `exclude`)

Patterns match **project-relative POSIX paths** (even when `path` is a subdirectory scope).

| Pattern | Matches |
|---|---|
| `*.ts` | Any file whose **basename** ends in `.ts` anywhere in the tree (patterns without `/` match basenames) |
| `src/*.ts` | Only direct `.ts` children of `src/` |
| `src/**` | Every file under `src/` at any depth |
| `**/*.test.ts` | Any `*.test.ts` file at any depth (including project root) |
| `src/{api,web}/**` | Files under `src/api/` or `src/web/` (`{a,b}` alternation) |
| `file[0-9].txt` | Character classes; `[!0-9]` / `[^0-9]` negate |
| `?` | Any single character except `/` |

`*.ts`, `*.json` and similar basename patterns are the most convenient `include` filters. A trailing `/` (e.g. `docs/`) is treated as `docs/**`. Glob matching is case-sensitive. Matching characters: `*` (not `/`), `**` (any depth), `?` (not `/`), `[...]`, `{a,b}`.

`include` restricts candidates; `exclude` removes files after include. `exclude` is additive: it does not re-enable default-excluded directories (use `useDefaultExcludes: false` for that) or files matched by `.gitignore`.

## Default excluded directories and `.gitignore`

When `useDefaultExcludes` is true (default), directories with these names are skipped at any depth:

`.git`, `node_modules`, `context_modules`, `dist`, `build`, `coverage`, `.next`, `.nuxt`, `.turbo`, `.cache`, `.venv`, `venv`, `__pycache__`, `.pytest_cache`, `target`, `vendor`.

Independently of `useDefaultExcludes`, the project `.gitignore` and nested `.gitignore` files (when present) are always parsed and matched files/directories are skipped by `list_files` and `search_text`, hidden by `project_overview`, and refused by `file_slice` with `GITIGNORED_PATH`. Supported syntax includes comments (`#`), negation (`!`), trailing `/` for directories, anchored patterns (`/foo` or `foo/bar`), basename patterns (`*.log`), `**`, `?`, `[...]` and backslash escapes. As in git, a file inside an ignored directory cannot be re-included by a negation pattern.

Symlinks (files or directories) are never followed or returned.

## `list_files`

- `path` must be a directory (or the root `"."`); a file path fails with `NOT_A_DIRECTORY`.
- Results are sorted with plain string ordering, absolute-style POSIX relative paths.
- Page with `offset` + `limit` (default 0 / 200, max 5000). `hasMore` is `offset + count < total`.

## `file_slice`

- `startLine` defaults to 1; `endLine` is inclusive. If `endLine` is omitted (or wider than `maxLines`), the range is capped at `maxLines` (default 120, max 500) lines from `startLine`.
- `endLine < startLine` fails with `INVALID_INPUT`.
- Lines longer than `maxLineLength` (default 300) are clipped with `...`.
- Empty files and `startLine` beyond the end return `lines: []`, the real `totalLines`, `hasMore: false` and an `endLine` of `startLine - 1`.
- `hasMore` is true when `endLine < totalLines`; continue with `nextStartLine`.
