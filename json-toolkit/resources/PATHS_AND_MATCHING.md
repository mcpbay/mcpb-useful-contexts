---
name: paths_and_matching
description: "How to address values (paths), filter/search values (where predicates, json_find modes), paginate results and interpret previews. Read after CONCEPT and before using json_read, json_keys, json_find, json_set, json_remove or json_patch."
title: Paths, Predicates and Pagination
mimeType: text/markdown
tags: [read, write]
---

# Paths, Predicates and Pagination

## Path syntax

Every `path`, `paths[i]`, `operations[i].path` and `operations[i].from` accepts three equivalent forms:

| Form | Example | Notes |
|---|---|---|
| Dotted shorthand | `foo.bar.1.zoo` | Numeric segments address array indices (0-based). Escape a literal dot in a key with a backslash: `meta.a\.b`. Root is `""` or `"$"`. |
| JSON Pointer (RFC 6901) | `/foo/bar/1/zoo` | Unambiguous for every key. `~` is escaped as `~0` and `/` as `~1`. Root is `""`. |
| Array of segments | `["foo", "a.b", 1]` | Best for keys containing dots, spaces, empty strings or other special characters. Segments are strings or non-negative integers. |

**Tool outputs always use JSON Pointer paths** (for example `/foo/bar/1/zoo`), because they can be pasted directly into another tool. To inspect a key whose name contains `/` or `~`, use an array of segments or the escaped pointer; do not guess from the dotted display.

`path` is a location *inside the JSON*, never a file path. Files use `file` and `outputPath`.

### Rules for writes

- Writes accept only exact, concrete paths. There are no wildcards.
- Array indices are 0-based without leading zeros (`0`, `1`, ...). They never address from the end.
- `-` means "append" only in `json_patch` `add` for arrays. It is not valid in `json_set`, `json_remove` or in an intermediate segment.
- `json_set` adds missing **object** parents with `createParents: true`, wrapping remaining segments in new objects. Arrays never auto-fill: the only missing array index it can add is the next append index (equal to the current length). Existing scalars are never replaced implicitly as parents.
- `json_patch` follows RFC 6902: `add` requires the parent to exist, inserts before an array index (`0..length`, `-` appends) and sets/replaces object members. Use a previous `add` operation or `json_set` with `createParents` to create containers first.
- The root path is `""` or `[]`. `json_set` and `json_patch` `add`/`replace`/`copy`/`move` can target it. Removing the root is rejected (`CANNOT_REMOVE_ROOT`); use `replace` at the root to install a new document.

## Previews and truncation

Read results never dump unbounded strings. Preview fields are:

- `type`: `null`, `boolean`, `number`, `string`, `array` or `object`.
- `value`: scalar value for strings/booleans/null/ordinary numbers, or `{ "type": "number", "raw": "..." }` for numbers that need precision wrapping.
- `length` and `truncated: true`: present when a string preview was cut at `maxStringLength`.
- Containers in previews show only `type` (no contents).

In `json_read` summary mode, `maxStringLength` defaults to 200. In `json_read` `view:"full"`, strings are returned complete (up to the `maxBytes` guard) unless you set `maxStringLength` explicitly.

## Value predicates (`where`)

`json_keys` and `json_find` accept a `where` object. All supplied fields must match (AND). Unknown fields are rejected.

| Field | Type | Semantics |
|---|---|---|
| `type` | `"null" \| "boolean" \| "number" \| "string" \| "array" \| "object"` | JSON type. The only predicate that can match containers. |
| `equals` | any JSON value | Deep equality. Objects ignore key order; numbers compare by exact decimal value (`1` = `1.0`). String comparison respects `caseSensitive`. Only scalars are compared in streaming search; containers never match `equals`. |
| `contains` | string | Substring of a string value (no array/object contains). |
| `regex` | string | JavaScript regular expression (no surrounding slashes) tested against a string value. |
| `gt`, `gte`, `lt`, `lte` | number or string | Bounds on number or string scalars. Numeric bounds use JavaScript number comparison; use `equals` with `valueJson` when exact large-number comparison matters. Multiple bounds are ANDed. |
| `empty` | boolean | For strings only: matches `""` when true and non-empty strings when false. |
| `caseSensitive` | boolean | Default `true` (or the tool's `caseSensitive` for key names). Set `false` to make `equals`, `contains` and `regex` case-insensitive for strings. |

Examples:

```json
{ "where": { "type": "number", "gte": 18 } }
{ "where": { "equals": "admin" } }
{ "where": { "regex": "^prod-", "caseSensitive": false } }
{ "where": { "type": "object" } }
```

**Containers:** a container can match only `type`. If `where` contains any scalar criterion (`equals`, `contains`, `regex`, bounds, `empty`), containers do not match. Without `where`, key-only searches in `json_find` and key listings in `json_keys` include container-valued members.

## `json_find`

Required filters: at least one of `key` (exact property name), `keyPattern` (regex over property names) or `where` (value predicate). All supplied filters apply together.

- **Key filters** apply only to object members. Root values and array elements have no key, so they are skipped when `key`/`keyPattern` is present. An object member matches if its key matches, whatever its value type (unless `where` restricts it).
- **`path`** (scope) limits the search to the value at that path and all its descendants. The scope value itself is a candidate when it satisfies the filters.
- **`maxDepth`** is relative to the scope: the scope value is depth 0, its direct children depth 1, etc.
- **`mode`**:
  - `first` (default): stops at the first match in document pre-order and returns `found` plus `match`.
  - `last`: scans the whole scope, keeps only the final match, returns `found` plus `match`.
  - `all`: returns `matches` up to `limit` (default 50, max 500) and, if more exist, `nextCursor`.
  - `count`: scans the whole scope and returns only `count`.
- `caseSensitive` (default `true`) applies to `key` and `keyPattern` and is the default for string predicates in `where` (unless `where.caseSensitive` overrides it).
- Results are in document/pre-order. A container that matches `type` appears before its descendants.
- Every match has `path`, an optional `key` (only for object members) and preview fields.

## `json_keys`

`json_keys` reads the object at `path` (default root) and lists direct members only:

- `keyPattern` filters property names; `where` filters each child value.
- `limit` defaults to 100 (max 1000). `nextCursor` continues with later matches.
- Each entry has `key`, canonical `path` and preview fields.
- If the target is an array or scalar, the tool returns `TYPE_MISMATCH`; use `json_read` for arrays.
- `count` in the response is the number of entries returned on this page, not the total number of keys in the object.

## `json_read`

- **Scalar target:** returns `view:"scalar"` (or `"full"` when requested) with preview fields. `maxStringLength` defaults to 200; set it higher to get more characters in summary mode, or use `view:"full"` to get the complete string guarded by `maxBytes`.
- **Container target, default summary:** returns `type`, `total` (number of direct children), `returned`, and `entries`. Each entry has `path`, `key` (objects) or `index` (arrays), `type` and a preview. `entries` for child containers show only their type; read or summarize that child path for more.
- **Summary pagination:** `limit` defaults to 50; pass `nextCursor` as `cursor` to continue. `total` is always the direct child count of the target, and `nextCursor` appears only while more children remain.
- **`view:"full"`:** returns the complete value in `value`. It is guarded by `maxBytes` (default 262144, max 64 MiB) measured from the value's JSON source bytes. If the value is larger, the call returns `OUTPUT_TOO_LARGE` and writes nothing; browse it with summary mode or read a deeper path instead. `bytes` reports the source size when available.

## Pagination cursors

`nextCursor` is an opaque string; pass it back unchanged as `cursor`. Cursors encode how many matches/children to skip, so they are only meaningful for an unchanged source. Each new page scans from the beginning of the source before skipping the already-counted matches; memory stays bounded, but many pages over a huge file cost time proportional to pages × document size. Prefer a larger `limit` when you expect many results. Invalid or tampered cursors return `INVALID_CURSOR`.

## Early termination and validation

`json_read`, `json_keys` and `json_find` (`first`, or `all` after enough matches) may stop parsing before the end of the document. This is what makes them fast on huge files, but it means a successful read does not prove the rest of the file is valid JSON. Call `json_validate` before relying on full-file validity or before mutating. All write tools and `json_format` validate the complete document.
