---
name: files_and_large_data
description: "File write contract, atomicity, streaming behavior for large JSON files, formatting preservation, limits, errors and safety rules. Read after CONCEPT and before mutating or processing large files."
title: Files, Large Data and Safety
mimeType: text/markdown
tags: [read, write, convert]
---

# Files, Large Data and Safety

## The file write contract

1. **`file` is the source, `outputPath` is the destination.** For file sources, `outputPath` is required. The same path means in-place editing; a different path writes a new file and leaves the source untouched.
2. **Replacing a different existing file needs `overwrite: true`.** Otherwise the tool returns `OUTPUT_EXISTS` before doing any work. In-place edits (`outputPath` equal to `file`) do not need `overwrite`.
3. **Parent directories must already exist.** Targets in missing directories return `DIRECTORY_NOT_FOUND`; directories and symlinks are rejected (`NOT_A_FILE`, `SYMLINK_NOT_ALLOWED`).
4. **Writes are atomic.** Output is streamed to a hidden temporary file in the destination directory, synced, closed, and renamed over the target. If any error occurs, the temporary file is removed and the target is untouched. On platforms where rename cannot replace an existing file, the old target is moved to a backup first and restored if the replacement fails.
5. **`dryRun: true`** runs validation and planning (and, for `json_patch`, every operation against temporary files) but does not write the target. The response reports `dryRun: true` and a planned target.
6. **`expectedSha256`** is an optimistic lock checked against the source before work begins. If the file changed, the tool returns `CONTENT_HASH_MISMATCH` with expected and actual digests and writes nothing. Get the digest from `json_validate` (`file.sha256`) or from the `target.sha256` of a previous write. It is valid only for file sources.
7. **Paths stay inside the project root.** Relative paths are resolved from the current project root; absolute paths, `file://` URIs and `..` are accepted only if they remain inside the root. Symlinks are rejected for reads and writes so a link cannot redirect a write outside the project or be replaced unexpectedly.
8. **`.gitignore` paths are ignored.** Files and directories matched by the project `.gitignore` (root and nested files, when present) are refused for both `file` and `outputPath` with `GITIGNORED_PATH`. Standard gitignore rules apply (`#` comments, `!` negation, trailing `/`, anchored paths, basename patterns, `**`, `[...]`, escapes); as in git, a file inside an ignored directory cannot be re-included. Inline sources are unaffected.
9. **Do not edit a file concurrently outside these tools.** Offsets are planned from the source and then streamed to the temporary output; `expectedSha256` catches changes made before the operation starts, not an external writer racing during the copy.

### What the write tools change

| Tool | Effect on bytes |
|---|---|
| `json_set` | Replaces only the target value's byte range, or inserts a new member/element at the computed container position. All other bytes are copied unchanged. |
| `json_remove` | Deletes the removed members plus the necessary commas and adjacent indentation so the result stays clean, leaving every other byte unchanged. |
| `json_patch` | Each operation rewrites only affected ranges into a new temporary document. Untouched bytes survive every stage. `copy`/`move` insert the original value bytes. |
| `json_format` | Intentionally rewrites the whole document in pretty or minified form. |

Inserted literal values are compact in single-line containers and pretty-printed (with the container's inferred indentation unit) in multi-line containers. Copied/moved values keep their original layout. Existing formatting is not normalized; use `json_format` for that.

## Streaming and memory behavior

Native JSON tools use a custom incremental parser that reads files in 64 KiB chunks and works with byte offsets. They do not load the full document into memory.

| Tool | Passes and memory |
|---|---|
| `json_validate` | Streaming full parse for syntax/duplicate keys; SHA-256 is computed in a separate streaming pass. Memory is bounded by nesting depth and the unique key sets of currently open objects (needed to detect duplicate keys). |
| `json_read` | Streaming parse; keeps only the target subtree for `view:"full"` (bounded by `maxBytes`) or up to `limit` summary entries. Stops after the target is resolved/closed. |
| `json_keys` | Streaming parse of the target object; keeps only the returned page of entries. Stops when the target object closes or the page is known to have more. |
| `json_find` | Streaming parse; keeps only the final match (`last`), one match (`first`), a page (`all`) or a counter (`count`). `first` stops at the match; `all` stops once an extra match proves another page exists. |
| `json_set` / `json_remove` | One full planning/validation pass to locate byte ranges, then a streaming copy pass that applies the edits. Memory is bounded, not proportional to file size. |
| `json_patch` | Operations run sequentially, each producing a validated temporary document. A simple operation uses a planning pass plus a copy pass; `move` uses more (remove, then add copying the original bytes). Memory stays bounded. Slower than a single edit for many operations, but atomic. |
| `json_format` | One streaming parse that writes formatted tokens directly to a small output buffer and the temporary target; no tree is built. |
| `json_convert` | **Not streaming:** the source is parsed into a complete tree and the output is built in memory. Inputs are limited to 64 MiB and inline output to 1 MiB; use `outputPath` for larger converted outputs. |

Memory exceptions inside native tools: `json_patch` `test` and `captureValue`-style comparisons materialize the tested target subtree, and `json_convert` always materializes the document. The parser also decodes each string scalar as it is parsed, so the largest single scalar must fit in memory.

Time is linear in the scanned bytes. `last`, `count`, `validate`, mutations and formatting scan the whole file; `first` and targeted reads may stop early. The context's tool timeout is 60 seconds. There is no arbitrary file-size cap for native JSON tools, but a file large enough to exceed the timeout cannot be processed in one call. Pagination cursors skip matches/children by rescanning from the start of the source on each page, so many small pages cost more than one larger page.

## Number, encoding and formatting fidelity

- Numbers are stored as raw lexemes. Untouched values keep their exact original spelling (`1.0`, `1e3`, very large integers), and inserted numbers come from `value` (JS-normalized) or `valueJson` (exact text).
- Read results wrap numbers that cannot be represented safely in JavaScript as `{ "type": "number", "raw": "..." }`. Never reconstruct such a number from the wrapped value; pass its `raw` text using `valueJson` when writing it.
- Duplicate keys are rejected with both the line/column and the JSON Pointer of the duplicated key (`DUPLICATE_KEY`). They are never silently last-wins.
- UTF-8 with an optional BOM is supported. BOM, CRLF/LF newlines and indentation outside edited ranges are preserved.
- Only strict JSON is accepted: comments, trailing commas, single quotes, unquoted keys, leading zeros and non-finite literals are syntax errors.

## Validation and errors

Tool responses use one envelope:

```json
{ "ok": true, "...": "tool-specific fields" }
```

Failures are:

```json
{
  "ok": false,
  "error": {
    "code": "PATH_NOT_FOUND",
    "message": "Human-readable explanation",
    "details": { "optional": "structured context" },
    "hint": "Optional next step"
  }
}
```

`json_validate` is special: it returns `{ "ok": true, "valid": false, ... }` for a JSON syntax/duplicate-key problem, with `error.code`, `message`, `line`, `column`, `offset`, optional `pointer`, plus file `size` and `sha256`. Inability to read the file is a normal `ok:false` failure.

Common error codes: `INVALID_INPUT`, `INVALID_PATH`, `INVALID_JSON`, `INVALID_CURSOR`, `FILE_NOT_FOUND`, `NOT_A_FILE`, `DIRECTORY_NOT_FOUND`, `PATH_OUTSIDE_PROJECT`, `SYMLINK_NOT_ALLOWED`, `GITIGNORED_PATH`, `FILE_IO_ERROR`, `WRITE_ERROR`, `PATH_NOT_FOUND`, `TYPE_MISMATCH`, `INDEX_OUT_OF_RANGE`, `INVALID_INDEX`, `OUTPUT_EXISTS`, `OUTPUT_TOO_LARGE`, `CONTENT_HASH_MISMATCH`, `PATCH_CONFLICT`, `CANNOT_REMOVE_ROOT`, `TEST_FAILED`. Conversion-specific codes are in `CONVERSIONS`.

## What if the file is too large for the timeout?

Native read/edit tools need time proportional to the bytes they scan. Reduce work by narrowing `json_read`/`json_find` to a scope and small pages, or split the JSON into smaller files outside this context. `json_convert` is the only tool with a hard size limit (64 MiB input) because format adapters require a full tree; prefer native JSON tools for large files.
