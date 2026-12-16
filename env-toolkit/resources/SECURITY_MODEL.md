---
name: security_model
description: "Security guarantees and limits of the env toolkit: what redaction covers, why env_run needs user approval, exfiltration risks, audit trail and file restrictions. Read after CONCEPT before using env_run, env_set or env_equals."
title: Security Model
mimeType: text/markdown
tags: [read, write, run]
---

# Env Toolkit — Security Model

## Guarantees

1. **No tool returns a secret value.** Keys containing `SECRET` are refused by `env_get` (`SECRET_VALUE_PROTECTED`) and `env_equals` (`SECRET_COMPARISON_DENIED`). `env_keys` returns only names, class, state, duplicate names, line numbers and the file SHA-256.
2. **Secrets are written without being revealed.** `env_set` rejects an explicit `value` for secret keys (`SECRET_VALUE_NOT_ACCEPTED`); only `generate: true` is accepted and the response contains no value (only `key`, `action`, `generated`, `length`).
3. **No interpolation on read.** `${OTHER}` inside a `.env` value is literal, so a public variable cannot embed a secret through expansion. Only `env_run` expands placeholders, in-process, from variable names you write explicitly.
4. **Parser errors never echo content.** Syntax errors report only line number and, when safely parsed, the key name.
5. **Append-only writes.** `env_set` only appends at the end or replaces the value token of an existing key. It never deletes keys, comments or lines. Duplicated keys cannot be updated automatically (`DUPLICATE_KEY`). Writes are atomic, guarded by `expectedSha256` when provided, and new files are created with mode `0600` where supported.
6. **Redaction before truncation.** `env_run` captures extra bytes past the returned size, redacts, then truncates, so a secret starting before the cut is fully replaced instead of leaking a fragment.
7. **Audit trail without values.** `.env-audit.jsonl` at the project root records `env_run` (masked command preview, variables used, exit code) and `env_equals` (key and boolean only; never the expected guess). Audit failures never break the operation.

## Limits you must respect

- **`env_run` executes code with the secrets available.** The LLM writes the command, so the command can print, base64, hash or send a secret anywhere. Redaction protects against accidental leaks in logs, stack traces and HTTP responses, not against a deliberately or indirectly malicious command (for example prompt injection from repository content).
- **User approval is required.** The MCP client must be configured to ask the user before every `env_run` call (permission `ask`). The approval prompt and the returned `command` preview mask secret placeholders, so the user can inspect the executable, arguments and destination URLs before allowing the call. The context itself cannot open a confirmation dialog.
- **Executable allowlist.** `env_run` can only spawn executables listed in `deno.permissions.allowedExecutables` in the context `context.json`. Restrict that list to the runtimes and tools the project needs. Child processes have unrestricted OS-level network access: there is no portable per-domain restriction for spawned processes, so the approval prompt is the control against exfiltration.
- **Redaction coverage.** `redactText` replaces the literal secret, URL-encoded (once and twice), JSON-escaped, base64 (standard and URL-safe), and base64 tokens whose decoded bytes contain the secret (for example `Basic base64("user:secret")`). It does **not** cover arbitrary transformations: hex, hashes, compression, encryption, custom encodings, or a secret split across output chunks beyond the capture window. Never print or log secrets intentionally.
- **Files written by the child are not scanned.** If a command writes a secret to a file, the file contains the secret. Do not write secrets to disk; tests should print to stdout/stderr, which is redacted.
- **Other tools and sandbox.** The guarantee holds only while the agent cannot read `.env` through other tools. Exclude `.env*` from general code search/file tools, keep `.env` in `.gitignore`, and never paste secrets into prompts. The audit file starts with `.env-` so common `.env*` ignore rules cover it.
- **Comparison is not an oracle for secrets.** `env_equals` only accepts non-secret keys. Non-secret values are already readable with `env_get`; the comparison exists so the LLM can test an expected value without printing the stored one.
- **Approval preview.** Arguments passed to `env_run` are visible to the user before execution; placeholders like `$API_SECRET` stay unexpanded in the call and are shown as `[REDACTED]` in the result. Do not inline literal secret values (they are already in the session if you have them, which should never happen).
