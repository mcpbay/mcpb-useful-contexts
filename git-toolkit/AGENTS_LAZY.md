# Git Toolkit Context — Lazy Instructions

This context is loaded through its shared category tag `git`. Narrow it with item tags (combined with AND): `read` for status, log, blame and diff, `diff` for diff-producing tools, `history` for log/show/commit, `blame` for blame, and `write` for staging, unstaging and committing.

## Available resources

- **CONCEPT** — Purpose, design principles, path/ref safety, output bounds and the shared error envelope. Read first before using any tool.
- **TOOL_REFERENCE** — Compact argument, default, response and error-code lookup for all eight tools. Read after CONCEPT when you need exact option names and defaults.
- **DIFF_AND_HISTORY** — Structured diff schema, status codes, truncation semantics, log/show metadata and blame format. Read after CONCEPT before using `git_diff`, `git_status`, `git_show`, `git_log` or `git_blame`.
- **SAFE_WRITES** — Guardrails for staging, unstaging and committing: dryRun, expectedHead, hooks, identity errors and recovery hints. Read after CONCEPT before using `git_stage`, `git_unstage` or `git_commit`.
- **WORKFLOWS** — Concrete call sequences for reviewing changes, inspecting a commit, blame analysis and committing safely. Read after CONCEPT for end-to-end recipes.

## Available tools

- **git_status** — Branch/upstream state and staged/unstaged/untracked/conflicted lists with complete counts.
- **git_diff** — Structured bounded diff for working tree, staged index, or against a ref/range with path filters.
- **git_log** — Compact commit list with path/author/date/message filters and skip/limit pagination.
- **git_show** — One commit's metadata plus its bounded structured diff.
- **git_blame** — Line-range attribution with deduplicated commit metadata.
- **git_stage** — Stage explicit paths, optionally as a dry run.
- **git_unstage** — Unstage explicit paths without touching the working tree.
- **git_commit** — Commit the staged index with precondition checks, dryRun and expectedHead guard.

## Mandatory workflow

1. **Orient:** `git_status` first. Use `counts` for a cheap overview; inspect lists only as needed.
2. **Review changes:** `git_diff` for unstaged, `staged: true` for staged, `ref: "HEAD"` for all changes vs HEAD. Use `paths` to narrow and keep `contextLines` small (default 3).
3. **History:** `git_log` with `limit`/`skip` and filters; `git_show` with a commit hash from the log to see its diff; `git_blame` for a small line range (<= 60 lines by default) to trace why code exists.
4. **Write:** validate paths, stage with `git_stage`, review with `git_diff staged: true`, dry-run with `git_commit dryRun: true` if unsure, then commit with `expectedHead` set to the HEAD hash previously observed.
5. **Errors:** read `error.code` and `error.hint` before retrying. Common codes: `NOT_A_GIT_REPO`, `REF_NOT_FOUND`, `PATH_NOT_FOUND`, `HEAD_MISMATCH`, `NOTHING_STAGED`, `UNMERGED_PATHS`, `GIT_IDENTITY_MISSING`, `COMMIT_HOOK_FAILED`, `INVALID_INPUT`, `INVALID_PATH`, `PATH_OUTSIDE_PROJECT`.
