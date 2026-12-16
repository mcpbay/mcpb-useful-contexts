---
name: workflows
description: "Concrete call sequences for orienting in a repository, finding symbols and strings, paging results and reading only the needed line ranges. Read after CONCEPT for end-to-end recipes."
title: Workflows
mimeType: text/markdown
tags: [search, files, read, overview]
---

# Workflows

## 1. Orient in a new repository

Start cheap: one `project_overview` call replaces reading `package.json`, `deno.json`, `tsconfig.json`, lockfiles and directory listings.

```json
{}
```

Then list the relevant subtree with globs instead of a full tree:

```json
{ "path": "src", "include": ["**/*.ts"], "limit": 200 }
```

If `hasMore` is true, request the next page with `offset: 200`.

## 2. Find where something is defined or used

Search narrowly and read only the hit lines:

```json
{ "pattern": "export function parseConfig", "include": ["**/*.ts"], "path": "src" }
```

Response (abridged):

```json
{
  "ok": true,
  "scope": "src",
  "filesScanned": 12,
  "filesWithMatches": 1,
  "matchCount": 1,
  "matches": [
    { "path": "src/shared/config.ts", "matches": [{ "line": 14, "column": 17, "text": "export function parseConfig(input: string) {" }] }
  ],
  "truncated": false
}
```

Then read the function body:

```json
{ "path": "src/shared/config.ts", "startLine": 14, "endLine": 60, "maxLines": 60 }
```

## 3. Inspect surrounding code with context

When one line is not enough, request a small context window instead of reading the whole file:

```json
{ "pattern": "parseConfig\\(", "include": ["**/*.ts"], "contextLines": 2, "maxMatches": 10 }
```

Each match then has `before` and `after` arrays. Keep `contextLines` small (1–3); larger values multiply output size.

## 4. Search exact strings with regex metacharacters

Errors like `Invalid regular expression` or wrong matches usually come from unescaped metacharacters (`[`, `(`, `.`, `$`). Prefer literal mode:

```json
{ "pattern": "import { createHash } from \"node:crypto\";", "literal": true }
```

## 5. Page through many matches

When `search_text` returns `truncated: true`, continue with the same arguments plus `nextCursor`:

```json
{ "pattern": "TODO", "include": ["**/*.ts"], "cursor": "<nextCursor>" }
```

To reduce pages, narrow the scope (`path`, `include`) or ask for fewer results per page (`maxMatches`). Do not raise `maxBytes` unless you really need a large page.

## 6. Explore a directory tree cheaply

- Only filenames: `list_files` with `include: ["**/*.md"]`.
- Exclude tests: `exclude: ["*.test.ts", "**/*.spec.ts"]`.
- Search inside a single folder: `search_text` with `path: "docs"` and `include: ["*.md"]`.

## 7. Avoid common mistakes

- Do not pass absolute paths or paths with `..`; they are rejected with `PATH_OUTSIDE_PROJECT`.
- `list_files` expects a directory; use `file_slice` or `search_text` with a file path.
- Remember that `include`/`exclude` are matched against the **project-relative** path, not relative to `path`. `path: "src"` with `include: ["*.ts"]` still matches basenames anywhere under `src`, while `include: ["src/*.ts"]` matches direct children using the project-relative path.
- Default ignores hide `node_modules`, `vendor`, `dist`, `build`, `coverage`, `context_modules` and similar directories. Set `useDefaultExcludes: false` only when searching dependencies or build output intentionally.
- Files and directories matched by `.gitignore` are always ignored, even with `useDefaultExcludes: false`. Explicit ignored paths fail with `GITIGNORED_PATH`.
