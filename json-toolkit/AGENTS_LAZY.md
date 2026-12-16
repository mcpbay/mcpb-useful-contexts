# JSON Toolkit Context — Lazy Instructions

This context is loaded through its shared category tags `json` and `data`. Narrow it with item tags (combined with AND): `read` for validating, inspecting, reading and searching JSON, `write` for mutating or reformatting JSON, and `convert` (or a format tag `yaml`, `xml`, `csv`) for format conversion.

## Available resources

- **CONCEPT** — Purpose, the nine tools, inline vs file sources, reads vs writes, lossless numbers and the typical edit loop. Read first before using any tool.
- **PATHS_AND_MATCHING** — Path syntax, previews, `where` predicates, `json_find` modes, `json_read` views and pagination cursors. Read after CONCEPT and before using `json_read`, `json_keys`, `json_find`, `json_set`, `json_remove` or `json_patch`.
- **FILES_AND_LARGE_DATA** — File write contract, atomicity, `expectedSha256`/`dryRun`, streaming behavior and memory per tool, formatting preservation, limits, safety and error envelope. Read after CONCEPT and before mutating or processing large files.
- **CONVERSIONS** — YAML/XML/CSV mapping rules, options, warnings, limits and rejected/lossy cases. Read after CONCEPT and before using `json_convert`.
- **WORKFLOWS** — Concrete call sequences for exploring files, finding values, editing, patching, formatting and converting. Read after CONCEPT for end-to-end recipes.
- **TOOL_REFERENCE** — Compact argument, default, response and error-code lookup for every tool. Read after CONCEPT when you know the workflow but need the exact option names and defaults.

## Available tools

- **json_validate** — Strict full-file validation; returns syntax errors with location and the file SHA-256.
- **json_keys** — Lists/filter direct keys of an object with bounded previews and pagination.
- **json_read** — Reads a scalar, browses a container with summary pages, or returns a complete value guarded by `maxBytes`.
- **json_find** — Searches keys/values in first, last, all or count mode and returns canonical paths.
- **json_set** — Inserts or replaces one exact value, with optional object-parent creation and formatting-preserving atomic file writes.
- **json_remove** — Removes exact non-overlapping paths atomically while keeping surrounding formatting.
- **json_patch** — Applies ordered RFC 6902 operations atomically with `test`, `move`, `copy`, `dryRun` and revision checks.
- **json_format** — Pretty-prints or minifies JSON with bounded-memory streaming on files.
- **json_convert** — Converts between JSON, YAML, XML and CSV with documented mappings and options.

## Mandatory workflow

1. **Unknown JSON file:** call `json_validate` first. It returns syntax/duplicate-key diagnostics and `file.sha256`, which is the revision token for `expectedSha256`.
2. **Orient before reading:** use `json_keys` on an object, `json_read` in default summary mode on a container, or `json_find` to locate values. Never request `view: "full"` on a large container; browse with `limit` + `nextCursor` or read a deeper path. `view: "full"` is guarded by `maxBytes` (default 256 KiB); if it returns `OUTPUT_TOO_LARGE`, use summary mode.
3. **Choose the source deliberately:** `data` for small inline JSON; `file` for real files and large documents. `path` is a location inside the JSON, never a file path. `file` is the input file; `outputPath` is where a write goes. Paths matched by `.gitignore` are refused with `GITIGNORED_PATH`.
4. **Writes are explicit:** for file sources `outputPath` is required. Use `outputPath` equal to `file` for in-place edits; a different existing file needs `overwrite: true`. Nothing is written on error.
5. **Prefer safe edits:** use exact paths (no wildcards). Use `json_set` for one value, `json_remove` for exact deletions, and `json_patch` when several changes must succeed together or depend on current data (`test` then change). `add` does not create parents; `json_set` with `createParents: true` creates missing object containers.
6. **Guard and verify:** pass `expectedSha256` from the latest validate/write when editing a file. Use `dryRun: true` first for broad removals, multiple operations or conditional patches. After a write, the response's `target.sha256` is the new revision.
7. **Respect precision and strictness:** numbers are preserved as raw lexemes in files. Read results wrap unsafe numbers as `{ "type": "number", "raw": "..." }`; to write such an exact value use `valueJson` (JSON text), not `value`. Duplicate keys, comments and trailing commas are invalid JSON.
8. **Use `json_format` only for an intentional full reformat.** `json_set`, `json_remove` and `json_patch` already preserve untouched formatting and number text. Use `json_convert` for YAML/XML/CSV; read `CONVERSIONS` before relying on its mapping, and remember conversions are in-memory (64 MiB input, 1 MiB inline output).
