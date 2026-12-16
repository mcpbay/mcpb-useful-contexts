# Env Toolkit Context — Lazy Instructions

This context is loaded through its shared category tags `env` and `config`. Narrow it with item tags (combined with AND): `read` for inspecting, reading and comparing variables, `write` for adding or updating keys, and `run` for executing commands with the env loaded.

## Available resources

- **CONCEPT** — Purpose, strict SECRET naming convention, tool overview and how values are protected. Read first before using any `env_*` tool.
- **SECURITY_MODEL** — What is guaranteed (secrets never returned, redaction, append-only writes) and the limits of `env_run` (approval gate, exfiltration, redaction coverage). Read after CONCEPT before using `env_run`, `env_set` or `env_equals`.
- **ENV_SYNTAX** — Supported `.env` syntax, quoting, escapes, no interpolation, write semantics and line-ending preservation. Read after CONCEPT before editing or when a parse error occurs.
- **TOOL_REFERENCE** — Compact argument, default, response and error-code lookup for all five tools. Read after CONCEPT when you need exact option names and defaults.
- **WORKFLOWS** — Concrete call sequences for inspecting, adding secrets, rotating, comparing, running curl/node/deno tests and guarding edits. Read after CONCEPT for end-to-end recipes.

## Available tools

- **env_keys** — List keys with class (`secret` true/false), state (`set`/`empty`), duplicates, optional `.env.example` comparison and file SHA-256; never returns values.
- **env_get** — Read the value of a non-secret key; refuses keys containing `SECRET`.
- **env_equals** — Exact constant-time comparison of a non-secret key with an expected value; returns only `{ key, equals }`.
- **env_set** — Append or update one key atomically, preserving surrounding content; secret keys only via `generate: true` without revealing the value; no deletion.
- **env_run** — Run a command with the `.env` variables in the child environment and `$NAME`/`${NAME}` placeholders expanded in-process; redacts secrets from stdout/stderr and returns a masked command preview.

## Mandatory workflow

1. **Orient:** `env_keys` first; check `secret`, `state`, `duplicates` and the file `sha256`.
2. **Read:** `env_get` for non-secret values only; use `env_equals` when you only need to verify an expected value.
3. **Use secrets:** never read or echo them. Call `env_run` with the command as an `argv` array and `$SECRET_NAME` placeholders or code that reads the environment. The MCP client must ask the user to approve each `env_run`.
4. **Write:** `env_set` only appends or updates; for secrets pass `generate: true` (plus optional `length`/`alphabet`) and never expect the value back. Use `expectedSha256` and optionally `dryRun: true`.
5. **Select the file:** pass `file` explicitly (`.env`, `.env.local`, ...) when it is not the default `.env`.
6. **Errors:** read `error.code` and `error.hint` before retrying. Never retry `env_run` with a secret inlined in arguments.
