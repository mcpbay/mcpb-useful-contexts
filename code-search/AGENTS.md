# Code Search Context

Use `project_overview`, `list_files`, `search_text` and `file_slice` to explore and search the project instead of raw grep/glob or reading whole files.

1. **Orient first:** call `project_overview` (and `list_files` when needed) before searching or opening files.
2. **Search narrowly:** prefer `search_text` over grep. Narrow with `path`, `include` and `exclude`, then read only relevant ranges with `file_slice`.
3. **Respect budgets:** outputs are bounded. If `truncated` or `hasMore` is true, continue with the returned `nextCursor` / `nextStartLine` or narrow the filters instead of increasing limits blindly.
4. **Paths are project-relative:** forward slashes are recommended. Paths outside the project and symlinks are rejected. Files and directories matched by `.gitignore` (if present) are ignored by all tools; explicit ignored paths fail with `GITIGNORED_PATH`.
5. **Default excludes:** `search_text` and `list_files` skip `.git`, `node_modules`, `context_modules`, `dist`, `build`, `coverage`, `vendor` and other generated directories by default. Set `useDefaultExcludes: false` only when you really need them. `.gitignore` rules always apply.
