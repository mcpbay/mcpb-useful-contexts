---
name: tool_reference
description: "Compact argument, default, response and error-code lookup for project_overview, list_files, search_text and file_slice. Read after CONCEPT when you need exact option names and defaults."
title: Tool Reference
mimeType: text/markdown
tags: [search, files, read, overview]
---

# Tool Reference

## `project_overview`

No required arguments.

| Argument | Default | Notes |
|---|---|---|
| `includeDependencies` | `true` | Include `package.json` dependency groups (`name@version`) and `deno.json(c)` import specifiers |
| `maxDependencies` | `100` | Total dependency entries across all groups; sets `dependenciesTruncated: true` when capped |

Success payload:

```json
{
  "ok": true,
  "name": "my-app",
  "stack": ["node", "typescript", "git"],
  "packageManagers": ["pnpm"],
  "topLevel": { "dirs": ["src", "docs"], "files": ["package.json", "tsconfig.json"] },
  "files": {
    "manifests": ["package.json", "deno.json"],
    "configs": ["tsconfig.json", "pnpm-lock.yaml", "Dockerfile"],
    "docs": ["README.md", "AGENTS.md"],
    "entryPoints": ["src/index.ts"],
    "ci": [".github/workflows/ci.yml"]
  },
  "scripts": [
    { "runner": "pnpm", "source": "package.json", "name": "test", "command": "vitest run", "invoke": "pnpm run test" },
    { "runner": "deno", "source": "deno.json", "name": "check", "command": "deno check src/", "invoke": "deno task check" }
  ],
  "dependencies": {
    "packageJson": { "dependencies": ["zod@^4.3.6"], "devDependencies": ["typescript@^5.6.0"] },
    "deno": { "imports": ["zod"] }
  }
}
```

`stack` uses deterministic heuristics from existing files and `package.json`/`deno.json(c)` (for example `node`, `deno`, `typescript`, `python`, `rust`, `go`, `php`, `ruby`, `java`, `docker`, `github-actions`, `git`). `docs` may include the `docs` directory itself; `entryPoints` lists existing candidates only. Unparseable `package.json`/`deno.json(c)` produce `warnings` instead of failing. Files and directories matched by `.gitignore` are ignored in every section.

## `list_files`

| Argument | Default | Notes |
|---|---|---|
| `path` | `"."` | Directory scope, project-relative |
| `include` | — | Glob patterns (basename matching if no `/`) |
| `exclude` | — | Additional glob patterns to skip |
| `useDefaultExcludes` | `true` | Skip default ignored directories (`.gitignore` rules are always applied) |
| `offset` | `0` | Files to skip |
| `limit` | `200` | 1–5000 |

Success: `{ ok, path, total, count, offset, limit, hasMore, files }` where `files` is a string array of sorted project-relative POSIX paths. Files matched by `.gitignore` are excluded; an ignored `path` scope fails with `GITIGNORED_PATH`.

## `search_text`

| Argument | Default | Notes |
|---|---|---|
| `pattern` | required | 1–2000 chars, JS regex or literal |
| `literal` | `false` | Escape regex metacharacters |
| `path` | `"."` | File or directory scope |
| `include` | — | Glob patterns |
| `exclude` | — | Additional glob patterns |
| `caseSensitive` | `true` | Case sensitivity |
| `useDefaultExcludes` | `true` | Skip default ignored directories (`.gitignore` rules are always applied) |
| `contextLines` | `0` | 0–5 lines before and after each match |
| `maxMatches` | `50` | 1–500 matches per page |
| `maxMatchesPerFile` | `20` | 1–100 matches per file per page |
| `maxLineLength` | `240` | 1–2000 chars per line/context string |
| `maxBytes` | `32768` | 1024–262144 approximate byte budget for matches; at least one match is returned |
| `cursor` | — | Opaque cursor from a previous call |

Success: `{ ok, pattern, literal, caseSensitive, scope, filesScanned, filesWithMatches, matchCount, matches, skipped?, truncated, nextCursor?, hint? }`.

Each match: `{ line, column, text, before?, after? }`. Long lines are clipped **around the match**; `column` always refers to the original line.

Files matched by `.gitignore` are never searched; an ignored `path` scope fails with `GITIGNORED_PATH`.

Errors: `INVALID_PATTERN`, `INVALID_CURSOR`, `INVALID_PATH`, `PATH_OUTSIDE_PROJECT`, `PATH_NOT_FOUND`, `SYMLINK_NOT_ALLOWED`, `GITIGNORED_PATH`.

## `file_slice`

| Argument | Default | Notes |
|---|---|---|
| `path` | required | Project-relative file path |
| `startLine` | `1` | 1-based |
| `endLine` | `startLine + maxLines - 1` | Inclusive; must be >= `startLine` |
| `maxLines` | `120` | 1–500; also caps a wider `endLine - startLine + 1` |
| `maxLineLength` | `300` | 1–2000 chars; longer lines clipped with `...` |

Success: `{ ok, path, startLine, endLine, totalLines, hasMore, nextStartLine?, lines: [{ line, text }] }`.

Files matched by `.gitignore` are refused with `GITIGNORED_PATH`.

Errors: `INVALID_PATH`, `PATH_OUTSIDE_PROJECT`, `PATH_NOT_FOUND`, `NOT_A_FILE`, `SYMLINK_NOT_ALLOWED`, `GITIGNORED_PATH`, `FILE_TOO_LARGE`, `INVALID_INPUT`.
