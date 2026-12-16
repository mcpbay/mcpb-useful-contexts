---
name: concept
description: "Core concepts of the file metadata system: metadata-first workflow, the shared store, freshness model, result envelope and error codes. Read this first before using any tool."
title: Concept
mimeType: text/markdown
tags: [lookup, write, tags, maintenance]
---

# File Metadata Context — Concept

## Purpose

Reading whole files is expensive and often unnecessary. This context maintains a structured, shared and version-controlled description of every tracked project file: what it contains, what it does, which symbols it defines and how it is classified.

AI agents consult the metadata **before** reading a file, and update it **after** reading, creating or modifying one. The metadata lives in the repository so knowledge survives across sessions and is shared by the whole team.

## Metadata-first workflow

1. `get_file_metadata(path)` — returns the stored metadata plus a freshness check.
2. Decide from the result:
   - `found: false`: no metadata yet. Read the file, then `save_file_metadata`.
   - `freshness.status: "fresh"`: the metadata matches the current file content. Rely on it; only read the file if you need implementation details the metadata does not cover.
   - `freshness.status: "stale"`: the file content changed since the metadata was saved. Read the file again and overwrite its metadata with `save_file_metadata`.
   - `freshness.status: "file_missing"`: the tracked file no longer exists on disk. Remove the entry with `delete_file_metadata` or `prune_file_metadata`.
3. Use `search_file_metadata` to find candidates by text, tag, kind, language or symbol before grepping or reading many files, then `get_file_metadata` on the promising paths.
4. Tags are a controlled vocabulary: `list_tags` to see what exists, `define_tags` to register new tags, then `save_file_metadata`.

## Shared store

The store is a single JSON file at the project root:

```
<project root>/file-metadata.json
```

- **Versioned and shared**: commit it with the project so every agent and teammate uses the same knowledge.
- **Project root** is the current working directory of the tool process (`Deno.cwd()`). All stored paths are canonical POSIX paths relative to it (forward slashes, no `./` prefix, symlinks resolved).
- **Top-level shape**: `schemaVersion` (currently `1`), `updatedAt` (ISO-8601 UTC), `tags` (tag definitions) and `files` (entries keyed by relative path). See `METADATA_STRUCTURE`.
- **Deterministic output**: files, tags and symbols are written sorted with 2-space indentation and a trailing newline, so diffs stay clean.
- **Atomicity and concurrency**: every mutation re-reads the store under a short-lived lock directory (`.file-metadata.lock/`) and writes through a temporary file (`file-metadata.json.tmp-*`) followed by a rename. A crashed process leaves at most a stale lock, which is broken automatically after a few seconds. If no mutation actually changes anything, the store is not rewritten and `updatedAt` is preserved.
- **Integrity**: the store is validated when loaded. A corrupt file or an unsupported `schemaVersion` produces a structured error and is never overwritten automatically. Restore it from version control or fix it by hand.
- **Reserved paths**: `file-metadata.json`, `.file-metadata.lock/` and `file-metadata.json.tmp-*` cannot be tracked as metadata (`RESERVED_PATH`).
- **Ignored paths**: files and directories matched by `.gitignore` (root and nested files, when present) are ignored using standard gitignore rules (`#` comments, `!` negation, trailing `/` for directories, anchored paths, basename patterns, `**` and character classes). `get_file_metadata` and `save_file_metadata` reject them with `GITIGNORED_PATH`; `search_file_metadata`, `list_tags` usage counts and tag operations ignore stored entries for them; `prune_file_metadata` removes those entries. As in git, a file inside an ignored directory cannot be re-included.
- **Lazy creation**: read-only tools work on a missing store (empty results); the store file is created by the first mutation (`save_file_metadata`, `define_tags`, etc.).

## Freshness model

- `save_file_metadata` computes a **sha256** of the file content (`contentHash`, lowercase hex), plus `size` (bytes), `lines` and `language` (derived from the file name/extension), in a single streaming pass. These fields are computed, never accepted from the caller.
- `get_file_metadata` re-hashes the current file and compares it with `contentHash`:
  - `fresh` — hashes match.
  - `stale` — hashes differ (the file changed).
  - `file_missing` — the tracked path no longer exists as a regular file.
- `save_file_metadata` accepts an optional `expectedContentHash`. If the file changed between the moment the metadata was prepared and the save, the call fails with `CONTENT_HASH_MISMATCH` instead of recording metadata for the wrong content.
- `search_file_metadata` works only on the stored index (no file content is hashed); each result includes `fileExists` (a path check) so missing files are visible. Verify freshness of specific candidates with `get_file_metadata`.
- Metadata is language/content agnostic: any regular file can be tracked, including binary assets.

## Result envelope and error codes

Every tool returns either:

```json
{ "ok": true, "...": "tool-specific fields" }
```

or

```json
{
  "ok": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable explanation",
    "details": {},
    "hint": "What to do next (when applicable)"
  }
}
```

| Code | Meaning | Typical recovery |
|---|---|---|
| `INVALID_INPUT` | Invalid argument for the called tool (missing/wrong type, bad tag format, bad bounds). | Fix the arguments as described in `details`. |
| `INVALID_PATH` | The path is empty, too long, malformed or points to the project root. | Pass a file path relative to the project root. |
| `PATH_OUTSIDE_PROJECT` | The path (or a symlink target) escapes the project root. | Only files inside the project can be tracked. |
| `RESERVED_PATH` | The path is the metadata store, its lock directory or a temp store file. | Choose another file. |
| `GITIGNORED_PATH` | The path is matched by a project `.gitignore` file. | Choose another file or update `.gitignore`. |
| `FILE_NOT_FOUND` | `save_file_metadata` was called for a file that does not exist. | Check the path; metadata can only describe existing files. |
| `NOT_A_FILE` | The path exists but is not a regular file (e.g. a directory). | Provide a file path. |
| `INVALID_METADATA` | Metadata fields violate the schema or limits. `details.issues` lists each field. | Fix the listed fields; read `METADATA_STRUCTURE`. |
| `UNDEFINED_TAGS` | `save_file_metadata` used tags that are not in the vocabulary. `details.undefinedTags` lists them. | Call `define_tags` for them (or pick existing tags from `list_tags`) and retry. |
| `CONTENT_HASH_MISMATCH` | `expectedContentHash` differs from the current file content. | Re-read the file, update the metadata and retry with the current hash. |
| `TAG_NOT_FOUND` | `rename_tag` source tag is neither defined nor used. | Check `list_tags`. |
| `TAG_IN_USE` | `delete_tag` on a tag still used by files without `removeFromFiles: true`. | Pass `removeFromFiles: true` or use `rename_tag` to merge it. |
| `STORE_CORRUPT` | `file-metadata.json` is invalid JSON or does not match the store schema. | Restore from version control or fix the file; tools will not overwrite it. |
| `STORE_VERSION_UNSUPPORTED` | `schemaVersion` differs from the supported version (`1`). | Update the context or migrate the store manually. |
| `LOCK_TIMEOUT` | Could not acquire the store lock within the timeout. | Retry the call. |
| `STORE_IO_ERROR` | Reading/writing the store or lock failed (permissions, disk). | Check that the project root is writable. |
| `INTERNAL_ERROR` | Unexpected failure. | Report the message; avoid repeating the same call blindly. |

## Resources

- **METADATA_STRUCTURE** — exact schema and limits. Read before writing metadata.
- **WRITING_GUIDELINES** — how to produce high-quality metadata.
- **TAG_SYSTEM** — controlled tag vocabulary and filtering.
- **WORKFLOWS** — worked examples.
