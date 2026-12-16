---
name: tool_reference
description: "Compact argument, default, response and error-code reference for env_keys, env_get, env_equals, env_set and env_run. Read after CONCEPT when you need exact option names and defaults."
title: Tool Reference
mimeType: text/markdown
tags: [read, write, run]
---

# Env Toolkit — Tool Reference

All tools accept:

- `file?: string` — project-relative `.env` file, default `.env`, basename must be `.env` or `.env.<suffix>`, must stay inside the project and not traverse symlinks.

## env_keys

- Args: `file?`, `compareTo?: string` (another `.env*` file, e.g. `.env.example`).
- Response: `{ ok, file: { path, sha256 }, count, keys: [{ key, secret, state: "set"|"empty", lines: number[] }], duplicates?, comparison?: { reference, missing: string[], extra: string[], empty: string[] } }`.
- Never returns values.

## env_get

- Args: `file?`, `key` (required).
- Response: `{ ok, file: { path }, key, secret: false, state: "set"|"empty", value }`.
- Errors: `KEY_NOT_FOUND`, `SECRET_VALUE_PROTECTED`, `INVALID_KEY`.

## env_equals

- Args: `file?`, `key` (required, non-secret), `expected` (exact string, max 4096).
- Response: `{ ok, file: { path }, key, equals: boolean }`.
- Exact, case-sensitive, constant-time comparison. No prefix/regex/contains modes.
- Errors: `KEY_NOT_FOUND`, `SECRET_COMPARISON_DENIED`, `INVALID_KEY`.
- Best-effort audit entry in `.env-audit.jsonl` (no expected value).

## env_set

- Args: `file?`, `key`, `value?`, `generate?: boolean`, `length?: 8..512` (default 32), `alphabet?: "base64url"|"alphanumeric"|"hex"` (default `base64url`), `expectedSha256?`, `dryRun?: boolean`.
- Secret keys (name contains `SECRET`): `value` is rejected (`SECRET_VALUE_NOT_ACCEPTED`); `generate: true` is required (`SECRET_REQUIRES_GENERATION`).
- Non-secret keys: exactly one of `value` or `generate: true` (`MISSING_VALUE`, `AMBIGUOUS_VALUE`).
- Response: `{ ok, dryRun, file: { path, sha256, previousSha256 }, key, secret, action: "appended"|"updated", generated, changed, length? }` (`length` only when generated). The value is never returned.
- Writes atomically; new files get mode `0600` where supported. Errors: `INVALID_KEY`, `INVALID_VALUE`, `DUPLICATE_KEY`, `CONTENT_HASH_MISMATCH`, `SECRET_VALUE_NOT_ACCEPTED`, `SECRET_REQUIRES_GENERATION`, `MISSING_VALUE`, `AMBIGUOUS_VALUE`, `WRITE_ERROR`.

## env_run

- Args: `file?`, `argv: string[]` (required, min 1), `cwd?` (project-relative dir, default project root), `stdin?`, `timeoutMs?: 100..60000` (default 30000), `maxOutputBytes?: 256..262144` (default 65536).
- No shell: `argv[0]` is the executable, the rest are raw arguments. Supported executables are limited by `context.json` `deno.permissions.allowedExecutables`.
- Placeholders: `$NAME` or `${NAME}` expanded in-process from the selected `.env` in `argv` and `stdin`; `$$` is a literal `$`. Unknown name → `VARIABLE_NOT_FOUND`; empty value → `VARIABLE_EMPTY`; malformed `${...}` → `INVALID_PLACEHOLDER`.
- Child environment: minimal base (`PATH`, `PATHEXT`, `SystemRoot`/`SYSTEMROOT`, `TEMP`, `TMP`, `HOME`/`USERPROFILE`, etc.) plus every variable from the `.env` (last duplicate wins).
- Response: `{ ok, file: { path }, cwd, exitCode, success, stdout, stderr, stdoutTruncated, stderrTruncated, durationMs, command: string[] (masked preview), usedVariables: string[] }`. A non-zero exit code still returns `ok: true` with `success: false`.
- Errors: `EXECUTABLE_NOT_FOUND`, `EXECUTABLE_NOT_ALLOWED`, `EXECUTION_FAILED`, `COMMAND_TIMEOUT` (details include masked command and redacted partial output), plus path and placeholder errors.
- Output: secrets replaced by `[REDACTED]` (literal, URL-encoded, JSON-escaped, base64 and base64 tokens containing the secret), then truncated to `maxOutputBytes`.
- Every call should require user approval in the MCP client.
