---
name: workflows
description: "End-to-end recipes for exploring, searching, editing, patching, formatting and converting JSON with the json_* tools. Read after CONCEPT for concrete call sequences."
title: Workflows
mimeType: text/markdown
tags: [read, write, convert]
---

# Workflows

All examples show tool arguments as JSON. Inline `data` examples have no `outputPath`; file examples require it for writes.

## 1. Orient yourself in an unknown or large JSON file

Do not read the whole file. Validate it first, then inspect one level at a time.

```json
{ "file": "data/orders.json" }
```
→ `json_validate`, response includes `valid`, `file.sha256`, `root.type` and `root.children`.

```json
{ "file": "data/orders.json" }
```
→ `json_keys` lists top-level keys with types and bounded previews. If the document is an array, skip to `json_read`.

```json
{ "file": "data/orders.json", "path": "orders", "limit": 5 }
```
→ `json_read` summary: `total` is the number of orders, `entries` shows the first five. Continue with the returned `nextCursor` if needed:

```json
{ "file": "data/orders.json", "path": "orders", "limit": 5, "cursor": "<nextCursor>" }
```

Read one deeper object completely when it is small enough:

```json
{ "file": "data/orders.json", "path": "orders.0", "view": "full" }
```

If the response is `OUTPUT_TOO_LARGE`, stay in summary mode or read a deeper path. Keep the `sha256` from step 1 as `<revision>`.

## 2. Find keys and paths by value

Find the first match of an exact string value across the document:

```json
{ "file": "data/orders.json", "where": { "equals": "ORD-1042" }, "mode": "first" }
```
→ `found: true`, `match: { "path": "/orders/17/id", "key": "id", "type": "string", "value": "ORD-1042" }`.

Find the **last** `"pending"` status (scans the whole scope and keeps one match):

```json
{ "file": "data/orders.json", "key": "status", "where": { "equals": "pending" }, "mode": "last" }
```

List every path whose key is `total` and whose numeric value is at least 1000, with a page size of 20:

```json
{ "file": "data/orders.json", "key": "total", "where": { "type": "number", "gte": 1000 }, "mode": "all", "limit": 20 }
```
→ `matches[]` each with `path`, `key`, `type`, `value`; if more matches exist, pass `nextCursor` as `cursor`.

Count matches without returning them:

```json
{ "file": "data/orders.json", "key": "status", "where": { "equals": "failed" }, "mode": "count" }
```

Search only inside one subtree and limit relative depth:

```json
{ "file": "data/orders.json", "path": "customers.0", "where": { "equals": "admin" }, "key": "role", "maxDepth": 2 }
```

Filter direct keys of one object (cheaper than recursive search):

```json
{ "file": "data/orders.json", "path": "orders.0", "where": { "type": "number", "gte": 100 } }
```
→ `json_keys`: each entry has `key`, `path`, `type`, `value` (or `length`/`truncated` for long strings).

## 3. Read a value at a path

`foo.bar.1.zoo`, `/foo/bar/1/zoo` and `["foo", "bar", 1, "zoo"]` are equivalent.

```json
{ "data": { "foo": { "bar": [ { "zoo": "a" }, { "zoo": "hello" } ] } }, "path": "foo.bar.1.zoo" }
```
→ `{ "ok": true, "path": "/foo/bar/1/zoo", "view": "scalar", "type": "string", "value": "hello" }`.

Keys containing dots, slashes or tildes: use an array of segments or an escaped JSON Pointer.

```json
{ "data": { "meta": { "a.b": { "x/y": 7 } } }, "path": ["meta", "a.b", "x/y"] }
```

Long strings in summary mode are truncated at `maxStringLength` (default 200):

```json
{ "file": "data/page.json", "path": "html", "maxStringLength": 1000 }
```
→ `value` is at most 1000 characters, with `length` and `truncated: true`. Use `view: "full"` (guarded by `maxBytes`, default 256 KiB) for the complete string.

## 4. Safe targeted edits with `json_set` / `json_remove`

Update one scalar in place. Only the value's bytes change; everything else in the file is copied unchanged.

```json
{ "file": "data/users.json", "path": "users.1.role", "value": "admin", "outputPath": "data/users.json", "expectedSha256": "<revision>", "dryRun": true }
```
Run again with `"dryRun": false` (or omit it) to commit.

Insert a nested new key, creating missing object parents. Arrays only accept their next append index.

```json
{ "file": "data/users.json", "path": "users.1.preferences.theme", "value": "dark", "createParents": true, "outputPath": "data/users.json" }
```

Append to an existing array (index equals current length `2`):

```json
{ "file": "data/users.json", "path": "users.1.tags.2", "value": "beta", "createParents": true, "outputPath": "data/users.json" }
```

Replace the whole document (root):

```json
{ "file": "data/config.json", "path": "", "value": { "enabled": true }, "outputPath": "data/config.json" }
```

Remove two exact paths in one atomic edit. Array indices in `paths` refer to the original array. Overlapping paths (`a` and `a.b`) are rejected.

```json
{ "file": "data/users.json", "paths": ["users.0", "users.2", "legacy.old"], "outputPath": "data/users.json", "expectedSha256": "<revision>" }
```

Skip absent paths while removing the rest:

```json
{ "file": "data/users.json", "paths": ["users.0", "already.gone"], "ignoreMissing": true, "outputPath": "data/users.json" }
```

Write a copy instead of editing in place. Replacing an existing different file needs `overwrite: true`.

```json
{ "file": "data/users.json", "path": "users.0.role", "value": "admin", "outputPath": "data/users.new.json" }
```

Set an exact number that JavaScript would round:

```json
{ "data": {}, "path": "id", "valueJson": "9007199254740993" }
```

## 5. Conditional, multi-step edits with `json_patch`

Operations run in order; each sees the previous results. If any operation fails, nothing is written.

```json
{
  "file": "data/orders.json",
  "operations": [
    { "op": "test", "path": "orders.0.status", "value": "pending" },
    { "op": "replace", "path": "orders.0.status", "value": "paid" },
    { "op": "add", "path": "orders.0.paidAt", "value": "2026-01-15T10:00:00Z" },
    { "op": "add", "path": "orders.0.history.-", "value": { "event": "paid" } },
    { "op": "copy", "from": "orders.0.customer", "path": "orders.0.billing.customer" }
  ],
  "outputPath": "data/orders.json",
  "expectedSha256": "<revision>"
}
```

Key points:

- `test` is a deep comparison: object key order is ignored; numbers compare by exact decimal value (`1` equals `1.0`).
- Use `test` first when the edit depends on current data. A mismatch returns `TEST_FAILED` and the target stays untouched.
- `add` on an object sets or replaces the member. On an array it **inserts before** the index (`0..length`); `-` appends. To replace an array element use `replace`.
- `add` does **not** create parent containers. Create an object first (`{ "op": "add", "path": "billing", "value": {} }`) or use `json_set` with `createParents`.
- `remove`, `replace` and `test` require an existing target. Removing the root is rejected.
- `move` removes `from` first, then applies `add` at `path` using the resulting document (so array indices refer to the document after removal). Moving into a descendant of `from` is rejected. Moving to the same path is a no-op.
- `copy` copies the value at `from` as a snapshot. Copying the root into a child makes a nested snapshot of the whole document as it was before the `add`.
- For exact literals in `add`/`replace`/`test`, use `valueJson` instead of `value`.
- With files, every operation runs against temporary files and validates the intermediate document; only the final result is committed atomically.

## 6. Reformat without changing values

Pretty-print in place (only when a full reformat is intended; targeted edits preserve formatting better):

```json
{ "file": "data/config.json", "mode": "pretty", "indent": 2, "outputPath": "data/config.json" }
```

Minify to a new file with no trailing newline:

```json
{ "file": "data/config.json", "mode": "minify", "outputPath": "dist/config.min.json", "trailingNewline": false }
```

Both modes validate the whole document and stream directly to the temporary target. Number lexemes and key order are unchanged.

## 7. Convert formats

XML text to JSON and then save as YAML using a file:

```json
{ "text": "<catalog><book id=\"1\"><title>A</title></book></catalog>", "inputFormat": "xml", "outputFormat": "json" }
```
→ `{ "catalog": { "book": { "@id": "1", "title": "A" } } }`.

```json
{ "data": { "items": [ { "sku": "001", "qty": "2" } ] }, "outputFormat": "csv" }
```
→ CRLF CSV text; cells are not type-inferred when read back.

Convert a YAML file to JSON on disk:

```json
{ "file": "config.yaml", "outputFormat": "json", "outputPath": "config.json" }
```

Useful options: `yaml.multiDocument`, `xml.rootName`, `xml.declaration`, `xml.indent`, `csv.delimiter`, `csv.quote`, `csv.header`, `csv.columns`. Read `CONVERSIONS` when the mapping matters (XML attributes/arrays, mixed content, CSV shape, nulls). Conversions load the whole document: max 64 MiB input and 1 MiB inline output.

## 8. Handle common failures

| Error | What to do |
|---|---|
| `INVALID_JSON` | Use `json_validate` to get line/column and fix the syntax. Do not retry the edit until the file is valid. |
| `PATH_NOT_FOUND` | Inspect the parent with `json_keys`/`json_read` or search with `json_find`. For `json_set`, pass `createParents: true` only for missing object containers. |
| `TYPE_MISMATCH` | The parent (or `json_keys` target) has the wrong type; read it first and choose an object/array path. |
| `OUTPUT_EXISTS` | Choose a new `outputPath`, set `overwrite: true` to replace a different file, or use the source path for an in-place edit. |
| `OUTPUT_TOO_LARGE` | For `json_read` full: use summary mode/pagination or a deeper path. For conversion inline output: provide `outputPath`. |
| `CONTENT_HASH_MISMATCH` | The file changed. Re-run `json_validate`, recompute the edit against current content, and use the new digest. |
| `TEST_FAILED` | The precondition in a `json_patch` no longer holds. Re-read the target and decide whether the change is still wanted. |
| `PATCH_CONFLICT` | Simplify paths: no duplicate/overlapping removals, no move into a descendant. |
| `GITIGNORED_PATH` | The `file` or `outputPath` is matched by `.gitignore`. Choose a path outside ignored rules or update `.gitignore`. |
| `INVALID_CURSOR` | Omit `cursor` and start from the first page. |
