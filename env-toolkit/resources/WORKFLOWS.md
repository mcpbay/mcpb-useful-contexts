---
name: workflows
description: "Concrete call sequences for inspecting env files, adding or rotating secrets, comparing values, running curl/node/deno commands with placeholders and guarding edits. Read after CONCEPT for end-to-end recipes."
title: Workflows
mimeType: text/markdown
tags: [read, write, run]
---

# Env Toolkit — Workflows

## 1. Inspect a project

1. `env_keys` → read `keys` (`secret`, `state`), `duplicates`, `file.sha256`.
2. `env_keys` with `compareTo: ".env.example"` → see `comparison.missing`, `comparison.extra`, `comparison.empty`.
3. Read readable values with `env_get` (`{"key":"API_URL"}`) or check expected values with `env_equals` (`{"key":"DEBUG_MODE","expected":"true"}`).
4. Never call `env_get` or `env_equals` for keys whose name contains `SECRET`; they return `SECRET_VALUE_PROTECTED` / `SECRET_COMPARISON_DENIED`.

## 2. Add a new secret without ever seeing it

```json
{ "file": ".env", "key": "STRIPE_SECRET_KEY", "generate": true, "length": 48 }
```

Response: `{ "key": "STRIPE_SECRET_KEY", "action": "appended", "generated": true, "length": 48, ... }`. The value is written to disk and never returned. Use `dryRun: true` first if you want to preview action and paths. For secrets of another service with a fixed format you cannot generate (API keys issued by a provider), ask the user to add the line to `.env` manually; never ask them to paste it into the chat.

## 3. Rotate a secret

```json
{ "file": ".env", "key": "JWT_SECRET", "generate": true, "alphabet": "hex", "length": 64, "expectedSha256": "<sha256 from env_keys>" }
```

This replaces only the value token of the existing key. Existing keys are never deleted.

## 4. Add or update a public variable

```json
{ "file": ".env", "key": "LOG_LEVEL", "value": "debug", "dryRun": true, "expectedSha256": "<sha256>" }
```

Then repeat without `dryRun` after checking `action` and `sha256`.

## 5. Use a secret in an HTTP test (curl)

```json
{
  "file": ".env",
  "argv": ["curl", "-sS", "-H", "Authorization: Bearer $STRIPE_SECRET_KEY", "https://api.example.test/v1/me"]
}
```

The placeholder is expanded in-process; the approval prompt shows the argument with `$STRIPE_SECRET_KEY` unexpanded and the returned `command` preview shows `[REDACTED]`. `stdout`/`stderr` are redacted if the response echoes the value. Check `exitCode` and `success`. If the user rejects the URL, do not retry with another destination.

## 6. Use secrets from code (node/deno/python)

Write code that reads `process.env.NAME`, `Deno.env.get("NAME")` or `os.environ["NAME"]`, then run it:

```json
{ "file": ".env", "argv": ["node", "scripts/smoke-test.js"], "timeoutMs": 15000 }
```

The child receives only a minimal base environment plus the `.env` variables. Prefer printing results to stdout/stderr (redacted) instead of writing files that might contain secrets.

## 7. Pass a payload or token via stdin

```json
{ "file": ".env", "argv": ["curl", "-sS", "-X", "POST", "-H", "Content-Type: application/json", "--data-binary", "@-", "https://api.example.test/v1/items"], "stdin": "{\"token\":\"${MY_SECRET_TOKEN}\"}" }
```

`stdin` supports the same placeholders and is never returned.

## 8. Use another env file

Pass `file` explicitly in every call, for example `"file": ".env.local"` or `"file": "apps/api/.env.test"`. Readable files must be named `.env` or `.env.<suffix>` inside the project.

## 9. Recover from errors

- `SECRET_VALUE_PROTECTED` / `SECRET_COMPARISON_DENIED`: the key is secret by name; use `env_run` or `env_set` with `generate: true`.
- `SECRET_VALUE_NOT_ACCEPTED` / `SECRET_REQUIRES_GENERATION`: replace `value` with `generate: true`.
- `CONTENT_HASH_MISMATCH`: re-run `env_keys` and retry with the new `sha256`; re-check the diff of intent first.
- `DUPLICATE_KEY`: the key appears more than once; ask the user to fix the file manually (the tool never removes lines).
- `VARIABLE_NOT_FOUND` / `VARIABLE_EMPTY`: check the exact key name and whether it is set with `env_keys`.
- `COMMAND_TIMEOUT`: lower the work or raise `timeoutMs` up to 60000.
- `EXECUTABLE_NOT_ALLOWED`: the executable is not in `deno.permissions.allowedExecutables` in `context.json`; ask the user before changing context permissions.
