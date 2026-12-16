---
name: concept
description: "Core model of the JSON toolkit: inline data vs files, reads vs writes, lossless numbers, paths, atomic operations and which tool to use. Read this first before using any json_* tool."
title: Concept
mimeType: text/markdown
tags: [read, write, convert]
---

# JSON Toolkit — Concept

## Purpose

This context gives an LLM complete control over JSON data without writing code: validate, inspect, search, edit, format and convert JSON. It works both with small inline values and with JSON files that should not be loaded into the conversation or into memory.

There are **nine tools**:

| Tool | Kind | Use it to |
|---|---|---|
| `json_validate` | read-only | Validate strict JSON, get syntax errors and the file's SHA-256 revision. |
| `json_keys` | read-only | List or filter the direct keys of an object with bounded value previews. |
| `json_read` | read-only | Read a scalar, browse a container page by page, or return a complete small subtree. |
| `json_find` | read-only | Search recursively by property name and/or value: first, last, all or count. |
| `json_set` | write | Insert or replace one exact value; optionally create missing object parents. |
| `json_remove` | write | Remove one or several exact, non-overlapping paths. |
| `json_patch` | write | Apply ordered RFC 6902 operations (`add`, `remove`, `replace`, `move`, `copy`, `test`) atomically. |
| `json_format` | write/reformat | Prettify or minify without changing the JSON value. |
| `json_convert` | read/convert | Convert between JSON, YAML, XML and CSV in either direction. |

Read `PATHS_AND_MATCHING` before filtering or locating values, `FILES_AND_LARGE_DATA` before writing files, and `CONVERSIONS` before using `json_convert`. `WORKFLOWS` contains end-to-end recipes; `TOOL_REFERENCE` is a compact parameter/error lookup.

## Sources: inline data vs files

Every JSON tool accepts exactly one source:

- `data`: a JSON value passed inline as a tool argument. Use it for small documents or values you already have in the conversation.
- `file`: a path to a JSON file relative to the project root (absolute paths and `file://` URIs inside the project also work). Use it for real files and any large document: the file never has to pass through the model context.

Files and directories matched by the project `.gitignore` (root and nested files, when present) are ignored. Passing an ignored path as `file` or `outputPath` fails with `GITIGNORED_PATH`. Standard gitignore syntax is supported (`#` comments, `!` negation, trailing `/` for directories, anchored paths, basename patterns, `**`, `[...]` and backslash escapes); as in git, a file inside an ignored directory cannot be re-included. Inline `data`/`text` sources are not affected.

`path` is **not** the file path. `path` is a location inside the JSON document. `outputPath` is the destination file for writes. Keep these three names distinct:

```json
{ "file": "data/users.json", "path": "users.1.role", "outputPath": "data/users.json" }
```

Inline values are converted into the internal lossless model. Numbers in inline `data` have already been decoded by the tool transport, so large integers may already be rounded before the tool sees them. To write an exact large number or literal, pass JSON text in `valueJson` instead of `value`:

```json
{ "op": "add", "path": "id", "valueJson": "9007199254740993" }
```

## Reads vs writes

Read tools are non-destructive and return an `{ "ok": true, ... }` envelope on success. Lookups may stop early once the requested value or enough matches are found, so they prove nothing about syntax errors later in the file. `json_validate` always checks the whole file.

Write tools never modify or create a file implicitly:

- For a `file` source, `outputPath` is **required**. Set it to the same path as `file` for an in-place edit, or to another path to write a copy. Replacing a different existing file requires `overwrite: true`.
- For an inline `data` source, the updated value is returned inline. You may additionally provide `outputPath` to write it.
- File edits run against temporary data and replace the target atomically. If anything fails, the target stays as it was.
- Use `dryRun: true` to validate and plan without writing, and `expectedSha256` (from `json_validate` or a previous write) to reject edits when the file changed since it was inspected.
- `json_set`, `json_remove` and `json_patch` on files preserve all untouched bytes, including whitespace, key order and the original text of numbers. New literal values are formatted to fit their container; copied/moved values keep their original bytes. Run `json_format` when a uniform full reformat is intended.

## Lossless numbers

Numbers are kept as their original lexeme internally. Untouched numbers are never rounded when a file is edited, reformatted or copied. When a read returns a number that JavaScript cannot represent safely, it is returned as:

```json
{ "type": "number", "raw": "9007199254740993" }
```

Ordinary numbers are returned normally. Numeric equality (`where.equals`, `json_patch` `test`) compares exact decimal values, so `1`, `1.0` and `1e0` are equal and `9007199254740993` is not equal to `9007199254740992`.

## Strict JSON

Input must be strict JSON: double-quoted strings, no comments, no trailing commas and no duplicate object keys. Duplicate keys are rejected with both locations because a path would otherwise be ambiguous. A UTF-8 BOM is accepted and preserved in byte-preserving file edits. Files must be UTF-8.

## Typical loop

1. `json_validate` on an unknown file (gets `sha256` and root type).
2. Orient with `json_keys`, `json_read` in summary mode, or `json_find`. Avoid full reads of large containers.
3. For a single change, use `json_set` or `json_remove`; for several dependent changes or conditional changes, use `json_patch` with `test` operations.
4. Pass `outputPath` (and usually `expectedSha256`) to write. Use `dryRun` first for risky patches or removals.
5. Optionally `json_validate` the result and use the returned `sha256` as the new revision.
