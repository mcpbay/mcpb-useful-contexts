---
name: tool_reference
description: "Compact parameter, response and error-code lookup for all nine json_* tools. Read after CONCEPT when you know the workflow but need the exact option names and defaults."
title: Tool Reference
mimeType: text/markdown
tags: [read, write, convert]
---

# Tool Reference

All JSON tools accept exactly one of `data` (inline JSON value) or `file` (path to a JSON file). `path` is always a JSON location, never a file path. File writes require `outputPath` and accept `overwrite`, `expectedSha256` and `dryRun`. `json_validate` takes only `file`. Any `file` or `outputPath` matched by `.gitignore` fails with `GITIGNORED_PATH`.

## `json_validate`

| Argument | Type | Notes |
|---|---|---|
| `file` | string | Required. JSON file inside the project. |

Success: `{ ok, valid, file: { path, format, size, sha256 }, root: { type, children? } }` when valid. When invalid: `ok:true, valid:false, file, error: { code, message, line, column, offset, pointer? }`. IO/path errors use the normal `ok:false` envelope. `file.sha256` is the revision token for `expectedSha256`.

## `json_keys`

Lists direct keys of the object at `path`.

| Argument | Default | Notes |
|---|---|---|
| `path` | root | Object location. |
| `keyPattern` | — | Regex over property names (no slashes). |
| `where` | — | Value predicate over child values; see `PATHS_AND_MATCHING`. |
| `caseSensitive` | `true` | For `keyPattern` and default for `where` string comparisons. |
| `limit` | `100` | 1–1000 entries per page. |
| `cursor` | — | Previous `nextCursor`. |
| `maxStringLength` | `200` | 1–20000. |

Success: `source, path, count` (entries on this page), `keys: [{ key, path, type, value?, length?, truncated? }]`, optional `nextCursor`. Errors: `PATH_NOT_FOUND`, `TYPE_MISMATCH` (target not object), `INVALID_CURSOR`, `INVALID_INPUT`.

## `json_read`

| Argument | Default | Notes |
|---|---|---|
| `path` | root | Target value. |
| `view` | `summary` | `summary` for containers, or `full`. Scalars are returned directly in either mode. |
| `limit` | `50` | 1–1000 direct children per summary page. |
| `cursor` | — | Previous `nextCursor` (summary only). |
| `maxBytes` | `262144` | `view:"full"` size guard (source bytes), max 64 MiB. |
| `maxStringLength` | `200` summary | In full mode strings are complete unless explicitly set. Max 10,000,000. |

Responses:

- Scalar target: `source, path, view: "scalar" | "full", type, value, length?, truncated?`.
- Container summary: `source, path, view: "summary", type, total, returned, entries[], nextCursor?`. Entries: `path`, `key` or `index`, `type`, preview.
- Container full: `source, path, view: "full", type, value, bytes`.

Errors: `PATH_NOT_FOUND`, `OUTPUT_TOO_LARGE`, `INVALID_CURSOR`, `INVALID_JSON`.

## `json_find`

| Argument | Default | Notes |
|---|---|---|
| `path` | root | Search scope: scope value plus descendants. |
| `key` | — | Exact object property name. |
| `keyPattern` | — | Regex over object property names. |
| `where` | — | Value predicate. At least one of `key`, `keyPattern`, `where` is required. |
| `caseSensitive` | `true` | Key matching and default for `where`. |
| `mode` | `first` | `first`, `last`, `all`, `count`. |
| `maxDepth` | unlimited | 0–512, relative to `path` (scope = depth 0). |
| `limit` | `50` | 1–500 matches per page in `all`. |
| `cursor` | — | Previous `nextCursor` in `all`. |
| `maxStringLength` | `200` | 1–20000. |

Responses (all include `source, path, mode`):

- `first` / `last`: `found`, `match` (`{ path, key?, type, value?, length?, truncated? }` or `null`).
- `all`: `returned`, `matches[]`, optional `nextCursor`.
- `count`: `count`.

Matching uses only actual object property names for key filters; array elements and root have no key. Containers match only `where.type`. See `PATHS_AND_MATCHING` for full predicate semantics. Errors: `INVALID_INPUT`, `INVALID_CURSOR`, `INVALID_JSON`.

## `json_set`

| Argument | Default | Notes |
|---|---|---|
| `path` | required | Exact target, including root `""`/`[]`. |
| `value` or `valueJson` | one required | Normal JSON value or exact JSON text. Not both. |
| `createParents` | `false` | Create missing object containers (wrapping remaining segments in new objects) and allow the next array append index. Never overwrites scalar ancestors. |
| `outputPath` | required for files | Same path as `file` = in-place. |
| `overwrite` | `false` | Needed when replacing a different existing `outputPath`. |
| `expectedSha256` | — | Files only. |
| `dryRun` | `false` | Validate/plan without writing. |

Behavior: replaces an existing value; for arrays, an existing index replaces, and index `length` appends (with `createParents: true`, since the node is missing). File edits preserve untouched bytes. Errors: `PATH_NOT_FOUND`, `TYPE_MISMATCH`, `INDEX_OUT_OF_RANGE`, `INVALID_INDEX`, `OUTPUT_EXISTS`, `CONTENT_HASH_MISMATCH`, `INVALID_JSON`, `INVALID_INPUT`.

Inline response adds `value` (the updated document). File response: `source, path, changed, dryRun, target: { path, inPlace, bytesWritten?, sha256?, planned? }`.

## `json_remove`

| Argument | Default | Notes |
|---|---|---|
| `paths` | required | Non-empty array of exact paths; no root; no duplicates or overlapping ancestor/descendant pairs. |
| `ignoreMissing` | `false` | Skip and report absent paths instead of failing. |
| `outputPath`, `overwrite`, `expectedSha256`, `dryRun` | — | Same file contract as `json_set`. |

Array indices of the same parent refer to the original array. Errors: `PATH_NOT_FOUND`, `CANNOT_REMOVE_ROOT`, `PATCH_CONFLICT`, `OUTPUT_EXISTS`, `CONTENT_HASH_MISMATCH`, `INVALID_JSON`.

Response: `removed[]`, optional `missing[]`, `changed`, `dryRun`, optional inline `value`, optional `target`.

## `json_patch`

| Argument | Default | Notes |
|---|---|---|
| `operations` | required | Non-empty array of operation objects. |
| `outputPath`, `overwrite`, `expectedSha256`, `dryRun` | — | Same file contract as `json_set`. |

Operation fields: `op` (`add`, `remove`, `replace`, `move`, `copy`, `test`), `path` (required), `from` (move/copy only), `value` or `valueJson` (add/replace/test only). No other fields are allowed.

| Op | Semantics |
|---|---|
| `add` | Object: set/replace member. Array: insert **before** index `0..length`; `-` appends. Root: replace whole document. Parent must exist. |
| `remove` | Remove existing target. Root is rejected. |
| `replace` | Replace existing target (root allowed). |
| `move` | Remove `from`, then add at `path` in the resulting document. Same path = no-op; moving into a descendant is rejected. |
| `copy` | Add a snapshot of the value at `from` to `path`. |
| `test` | Deep equality check; failure returns `TEST_FAILED` and nothing is applied. |

All operations run in order; each sees prior operations. Success: `operations` (count), `changed`, optional inline `value`, optional `target`. Errors are wrapped with the failing operation number in `error.details.operation` and keep the underlying code: `PATH_NOT_FOUND`, `INDEX_OUT_OF_RANGE`, `PATCH_CONFLICT`, `CANNOT_REMOVE_ROOT`, `TEST_FAILED`, `INVALID_INPUT`, `OUTPUT_EXISTS`, `CONTENT_HASH_MISMATCH`, `INVALID_JSON`.

## `json_format`

| Argument | Default | Notes |
|---|---|---|
| `mode` | required | `pretty` or `minify`. |
| `indent` | `2` | 1–8 spaces, pretty only. |
| `trailingNewline` | `true` pretty, `false` minify | Append final newline. |
| `outputPath`, `overwrite`, `expectedSha256`, `dryRun` | — | Same file contract as `json_set`. |

Inline success returns formatted `text` and `bytes` (and `value` for minify). File success streams to `outputPath` and returns `mode, changed, dryRun, target`. Errors: `OUTPUT_EXISTS`, `CONTENT_HASH_MISMATCH`, `INVALID_JSON`.

## `json_convert`

| Argument | Notes |
|---|---|
| `data` / `text` / `file` | Exactly one source. `data` is inline JSON only; `text` needs `inputFormat`; `file` infers format from `.json`, `.yaml`/`.yml`, `.xml`, `.csv` when `inputFormat` is omitted. |
| `inputFormat` | `json`, `yaml`/`yml`, `xml` or `csv`. |
| `outputFormat` | Required: `json`, `yaml`, `xml` or `csv`. |
| `yaml` | `{ multiDocument? }`. |
| `xml` | `{ rootName?, declaration?, indent? }`. |
| `csv` | `{ delimiter?, quote?, header?, columns? }`. |
| `outputPath`, `overwrite`, `dryRun` | No implicit file writes; overwriting any existing file requires `overwrite:true`. |

Success: `input, inputFormat, outputFormat, bytes, warnings`, plus `text` (no `outputPath`) or `target`. Limits: 64 MiB input, 1 MiB inline output. Errors include `INVALID_YAML`, `YAML_MULTIPLE_DOCUMENTS`, `INVALID_XML`, `UNSUPPORTED_XML`, `UNSUPPORTED_XML_MIXED_CONTENT`, `INVALID_XML_NAME`, `INVALID_XML_KEY`, `XML_ROOT_REQUIRED`, `XML_ROOT_MULTIPLE_ELEMENTS`, `INVALID_CSV`, `CSV_SHAPE_ERROR`, `UNSUPPORTED_VALUE`, `INVALID_ENCODING`, `FILE_TOO_LARGE_FOR_CONVERSION`, `INPUT_TOO_LARGE_FOR_CONVERSION`, `OUTPUT_EXISTS`, `OUTPUT_TOO_LARGE`. See `CONVERSIONS` for mapping details.
