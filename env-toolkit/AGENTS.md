# Env Toolkit Context

Use `env_keys`, `env_get`, `env_equals`, `env_set` and `env_run` to manage and use `.env` files. All tools return `{ ok: true, ... }` or `{ ok: false, error: { code, message, details?, hint? } }`.

## Secret naming convention (strict)

- A key is **secret** when its name contains `SECRET` anywhere (case-insensitive): `SECRET`, `SECRET_KEY`, `MY_SECRET`, `MY_SECRET_KEY`, `CLIENT_SECRET`, etc. Any new variable that must not be exposed **must** follow this convention.
- Every key whose name does **not** contain `SECRET` is readable. Non-secret internal variables must **not** contain `SECRET` in their name.
- The name is the policy: there is no policy file and no extra sensitive-word heuristic. Do not try to classify other names as secret; if a variable must stay hidden, ask the user to rename it to include `SECRET`.

## Mandatory workflow

1. **Inspect first:** call `env_keys` to see key names, their class (`secret` true/false), state (`set`/`empty`), duplicates and the file SHA-256. Pass `compareTo` (for example `.env.example`) to detect missing/extra/empty keys.
2. **Reading values:** use `env_get` only for non-secret keys. `env_get` refuses keys containing `SECRET` with `SECRET_VALUE_PROTECTED`. Never ask the user to paste a secret into the chat and never attempt to read `.env` with other tools.
3. **Comparing without reading:** `env_equals` checks exact equality of a non-secret variable against an expected value and returns only `{ key, equals }`. It is denied (`SECRET_COMPARISON_DENIED`) for secret keys.
4. **Using secrets:** never copy a secret value into code, arguments or files. Use `env_run` with an `argv` array and `$NAME` / `${NAME}` placeholders (expanded in-process, no shell) or let the child code read `process.env.NAME` / `os.environ["NAME"]`. Output is redacted but not omniscient: do not write secrets to files or logs, and do not send them to destinations the user has not approved. Every `env_run` call requires user approval in the MCP client.
5. **Writing:** `env_set` is append-only: it adds new keys at the end or updates an existing key's value; it never deletes keys or comments. Secret keys accept only `generate: true` (optional `length`, `alphabet`); an explicit `value` is rejected with `SECRET_VALUE_NOT_ACCEPTED` because it would enter the session. Use `dryRun: true` and `expectedSha256` from `env_keys` to guard edits.
6. **Selecting the file:** every tool takes an optional `file` (default `.env`), restricted to project-relative paths named `.env` or `.env.<suffix>` inside the project. Pass it explicitly when the project uses `.env.local`, `.env.production`, etc.
7. **Errors:** read `error.code` and `error.hint` before retrying. Common codes: `INVALID_ENV_SYNTAX`, `SECRET_VALUE_PROTECTED`, `SECRET_COMPARISON_DENIED`, `SECRET_VALUE_NOT_ACCEPTED`, `SECRET_REQUIRES_GENERATION`, `KEY_NOT_FOUND`, `DUPLICATE_KEY`, `CONTENT_HASH_MISMATCH`, `VARIABLE_NOT_FOUND`, `COMMAND_TIMEOUT`, `EXECUTABLE_NOT_FOUND`, `EXECUTABLE_NOT_ALLOWED`, `INVALID_ENV_FILE`, `PATH_OUTSIDE_PROJECT`.
