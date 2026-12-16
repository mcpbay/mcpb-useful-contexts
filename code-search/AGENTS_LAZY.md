# Code Search Context — Lazy Instructions

This context is loaded through its shared category tags `code` and `search`. Narrow it with item tags (combined with AND): `overview` for project orientation, `files` for listing files, `search` for searching file contents, and `read` for reading line ranges.

## Available resources

- **CONCEPT** — Purpose, the four tools, output budgets, pagination and error envelope. Read first before using any tool.
- **SEARCH_AND_GLOBS** — Regex/literal search rules, glob syntax, default excluded directories, result fields, cursor pagination and truncation. Read after CONCEPT before using `search_text` or `list_files`.
- **TOOL_REFERENCE** — Compact argument, default, response and error-code lookup for every tool. Read after CONCEPT when you need exact option names and defaults.
- **WORKFLOWS** — Concrete call sequences for orienting in a repository, finding code, and reading a section cheaply. Read after CONCEPT for end-to-end recipes.

## Available tools

- **project_overview** — Compact project summary: stack, package managers, top-level entries, notable files, git-free scripts and direct dependencies.
- **list_files** — Sorted project-relative file paths with include/exclude globs and offset/limit pagination.
- **search_text** — Bounded regex or literal search returning matches grouped by file with line/column and optional context lines.
- **file_slice** — Reads a bounded line range from one file with line numbers and paging metadata.

## Mandatory workflow

1. **Orientation:** call `project_overview` first; use `list_files` with globs instead of listing directories manually. Files and directories matched by `.gitignore` are always ignored; explicit ignored paths fail with `GITIGNORED_PATH`.
2. **Search:** call `search_text` with `path`, `include` and `exclude` to keep the candidate set small. Keep `contextLines` at 0 unless surrounding code is needed; use `maxLineLength` to clip long lines.
3. **Paging:** when `truncated` is true, pass the returned `nextCursor` with identical arguments to get the next page. Do not raise `maxMatches` or `maxBytes` unless you need more results in one page.
4. **Read sections:** call `file_slice` for a specific range found by search instead of reading a whole file. Continue with `nextStartLine` while `hasMore` is true.
5. **Precision:** regexes use JavaScript syntax without slashes. Pass `literal: true` for exact text. Matching is case-sensitive by default; set `caseSensitive: false` when appropriate.
6. **Failures:** errors return `{ ok: false, error: { code, message, details?, hint? } }`. Read the `hint` before retrying.
