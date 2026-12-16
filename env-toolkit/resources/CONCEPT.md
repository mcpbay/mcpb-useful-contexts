---
name: concept
description: "Core model of the env toolkit: strict SECRET naming convention, public vs secret keys, append-only writes and which tool to use. Read this first before using any env_* tool."
title: Concept
mimeType: text/markdown
tags: [read, write, run]
---

# Env Toolkit — Concept

## Purpose

This context lets an LLM manage and use `.env` files without secret values entering the conversation. It supports one project `.env` (or a chosen `.env.<suffix>`), enforces a strict naming convention, reads non-secret values, compares values, appends/updates keys atomically, and runs commands with the variables loaded in the child process while redacting secrets from the output.

## Strict SECRET naming convention

There is no policy file and no extra heuristic. **The name is the policy**:

- A key is **secret** if its name contains `SECRET` anywhere, case-insensitive: `SECRET`, `SECRET_KEY`, `MY_SECRET`, `MY_SECRET_KEY`, `CLIENT_SECRET`, `secretToken`.
- Every other key is **public/readable**. A non-secret internal variable must not contain `SECRET` in its name.
- Secret values are never returned by any tool. Public values can be read with `env_get` or checked with `env_equals`.
- If a variable must stay hidden, its name must include `SECRET`. Do not try to treat other names as secret.

## The five tools

| Tool | Kind | Use it to |
|---|---|---|
| `env_keys` | read-only | List keys with `secret` class, `set`/`empty` state, duplicates, optional comparison with another `.env` file and the file SHA-256. No values. |
| `env_get` | read-only | Return the value of a non-secret key. Refuses keys containing `SECRET` with `SECRET_VALUE_PROTECTED`. |
| `env_equals` | read-only | Exact constant-time comparison `key == expected` for a non-secret key; returns only `{ key, equals }`. Denied for secret keys. |
| `env_set` | write | Append a new key at the end or update an existing key's value, preserving everything else. Secret keys only via `generate: true` without showing the value. Never deletes keys or comments. |
| `env_run` | execute | Run an `argv` array (no shell) with the `.env` variables loaded in the child environment and `$NAME`/`${NAME}` placeholders expanded in-process. Output is redacted and truncated; the returned command preview masks secrets. |

## Selecting the env file

Every tool accepts an optional `file` (default `.env`). It must be a project-relative path whose basename is `.env` or `.env.<suffix>` (`.env.local`, `.env.test`, `apps/api/.env`, ...). Paths outside the project, symlinks and other filenames are rejected. The LLM chooses the file per call; there is no hidden state.

## How values stay out of the session

- Secret values are only ever loaded inside a tool process from disk.
- `env_set` with `generate: true` creates a random secret and stores it without returning it.
- `env_run` passes variables to the child environment and expands placeholders internally; returned stdout/stderr are redacted and previews show `[REDACTED]`.
- Errors from parsing never include raw lines or values.

Read `SECURITY_MODEL` before using `env_run`, `env_set` or `env_equals`. Read `ENV_SYNTAX` before writing or when a parse error occurs. `WORKFLOWS` has end-to-end recipes; `TOOL_REFERENCE` is the compact argument/error lookup.
