---
name: env_syntax
description: "Supported .env syntax, quoting, escapes, comments, duplicates, no interpolation, encoding rules and write/line-ending semantics. Read after CONCEPT before editing or when a parse error occurs."
title: Env Syntax
mimeType: text/markdown
tags: [read, write, run]
---

# Env Toolkit — .env Syntax

## Parsing rules

- UTF-8 text; an optional leading BOM is accepted and preserved on writes.
- Blank lines are ignored. A line whose first non-whitespace character is `#` is a comment and is preserved.
- Optional `export ` prefix: `export KEY=value` defines `KEY`.
- Key names match `[A-Za-z_][A-Za-z0-9_]*`. Optional spaces/tabs may surround `=`.
- **Unquoted values:** leading/trailing spaces and tabs are trimmed. A `#` at the start of the value or preceded by whitespace begins an inline comment; otherwise `#` is part of the value (URLs/fragments work).
- **Single-quoted values** `'...'`: literal content, `#` included; may span multiple lines.
- **Double-quoted values** `"..."`: support escapes `\n`, `\r`, `\t`, `\"`, `\\`, `\$`; may span multiple lines. Unknown escapes keep the backslash.
- After a closing quote, only whitespace and an optional `# comment` may follow on that line.
- **No variable interpolation:** `$VAR` and `${VAR}` inside `.env` values are stored and expanded literally. Variable expansion happens only inside `env_run` placeholders.
- **Duplicates:** the last occurrence wins for `env_get`, `env_equals` and `env_run`. `env_keys` reports duplicate names and all line numbers. `env_set` refuses to update a duplicated key (`DUPLICATE_KEY`).
- **Empty values:** `KEY=`, `KEY=""` and `KEY=''` are valid and have state `empty`. A placeholder referencing an empty variable fails with `VARIABLE_EMPTY`.

## Encoding on write

- Inline-friendly values (`[A-Za-z0-9_.\/:@%+,-]+`) are written unquoted.
- Anything else (empty, spaces, `#`, quotes, backslashes, newlines, tabs, `$` with unusual contexts) is written double-quoted on a single line with `\\`, `\"`, `\n`, `\r`, `\t` escapes. Reading it back yields the exact original value.
- Existing files keep their line-ending style (`\n` or `\r\n`); new files use `\n`.
- Updating an existing key replaces only its value token, preserving the key spelling, `export ` prefix, spacing before `=`, trailing spaces/comments and all other lines.
- Adding a key appends one assignment at the end, ensuring a trailing newline first.

## Errors

Syntax errors return `INVALID_ENV_SYNTAX` with `details.line` and, when safely parsed, `details.key`. They never include the raw line or value. Fix the file manually; the tools do not rewrite malformed content.

Supported error codes for this area: `INVALID_ENV_SYNTAX`, `INVALID_KEY`, `INVALID_PATH`, `INVALID_ENV_FILE`, `PATH_OUTSIDE_PROJECT`, `SYMLINK_NOT_ALLOWED`, `FILE_NOT_FOUND`, `NOT_A_FILE`, `DIRECTORY_NOT_FOUND`, `DUPLICATE_KEY`, `CONTENT_HASH_MISMATCH`, `WRITE_ERROR`.
