# Git Toolkit Context

Use `git_status`, `git_diff`, `git_log`, `git_show`, `git_blame`, `git_stage`, `git_unstage` and `git_commit` instead of raw `git status`/`git diff`/`git log`/`git show` commands. All tools return the uniform envelope `{ ok: true, ... }` or `{ ok: false, error: { code, message, details?, hint? } }`.

1. **Read before you write:** call `git_status` to understand the working tree, and `git_diff` with `staged: true` to review staged changes before committing.
2. **Only commit when asked:** do not create commits unless the user requested a commit. Stage only the intended paths — never stage `.` or unrelated files by accident.
3. **Guard mutations:** use `git_stage` with `dryRun: true` when unsure; pass `expectedHead` (from `git_status` or `git_log`) to `git_commit` to reject stale commits; use `git_commit` with `dryRun: true` to validate preconditions without committing.
4. **Respect output bounds:** `git_diff` and `git_show` cap output (`truncated`, `truncatedBy`, `summary` covers the full change); narrow with `paths`, reduce `contextLines`, or raise limits deliberately. `git_log` pages with `skip`/`limit` and reports `hasMore`/`nextSkip`.
5. **Safe inputs:** refs must not start with `-`; paths are project-relative plain paths (no absolute paths, no `..`, no pathspec magic). Symlinks are not followed by `git_blame`.
6. **Never rewrite history or push:** this context has no push, reset, rebase or force operations. Do not emulate them with shell commands.
