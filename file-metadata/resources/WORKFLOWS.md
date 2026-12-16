---
name: workflows
description: "Worked examples of the file-metadata tools: first lookup, defining tags, saving metadata, refreshing stale metadata, searching, tag maintenance and cleanup. Read after CONCEPT for concrete call and response shapes across lookup, write, tag-management and maintenance workflows."
title: Workflows
mimeType: text/markdown
tags: [lookup, write, tags, maintenance]
---

# Workflows

All examples use the uniform result envelope: success is `{ "ok": true, ... }`; failure is `{ "ok": false, "error": { "code", "message", "details?", "hint?" } }`.

## 1. Check a file before reading it

```jsonc
// get_file_metadata
{ "path": "src/auth/verify-token.ts" }
```

Untracked file (exists on disk):

```json
{
  "ok": true,
  "found": false,
  "path": "src/auth/verify-token.ts",
  "current": {
    "exists": true,
    "language": "typescript",
    "size": 2481,
    "lines": 87,
    "contentHash": "4f1c…64-hex-chars…9ab2"
  },
  "hints": [
    "No metadata exists for this file. Read the file, then call save_file_metadata with kind, summary, symbols and tags (define any new tags with define_tags first). Pass expectedContentHash from this response to guard against concurrent changes."
  ]
}
```

Next step: read the file, then follow workflow 2.

## 2. Define missing tags, then save metadata

```jsonc
// list_tags  →  { "ok": true, "total": 0, "tags": [] }

// define_tags
{
  "tags": [
    { "name": "auth", "description": "Authentication, authorization, sessions, tokens and permissions" },
    { "name": "security", "description": "Security-sensitive logic such as validation, crypto and sanitization" },
    { "name": "domain:auth", "description": "Authentication and identity business domain" }
  ]
}
```

```json
{ "ok": true, "created": ["auth", "domain:auth", "security"], "updated": [], "unchanged": [] }
```

```jsonc
// save_file_metadata
{
  "path": "src/auth/verify-token.ts",
  "kind": "code",
  "summary": "Verifies RS256 JWTs and returns the validated payload. Exports verifyToken, AuthPayload and TokenError; rejects expired, malformed or wrongly signed tokens.",
  "symbols": [
    { "name": "verifyToken", "kind": "function", "exported": true },
    { "name": "AuthPayload", "kind": "interface", "exported": true },
    { "name": "TokenError", "kind": "class", "exported": true }
  ],
  "tags": ["auth", "Security", "domain:auth"],
  "expectedContentHash": "4f1c…64-hex-chars…9ab2"
}
```

```json
{
  "ok": true,
  "status": "created",
  "path": "src/auth/verify-token.ts",
  "metadata": {
    "kind": "code",
    "summary": "Verifies RS256 JWTs and returns the validated payload. Exports verifyToken, AuthPayload and TokenError; rejects expired, malformed or wrongly signed tokens.",
    "symbols": [
      { "name": "AuthPayload", "kind": "interface", "exported": true },
      { "name": "TokenError", "kind": "class", "exported": true },
      { "name": "verifyToken", "kind": "function", "exported": true }
    ],
    "tags": ["auth", "domain:auth", "security"],
    "language": "typescript",
    "contentHash": "4f1c…64-hex-chars…9ab2",
    "size": 2481,
    "lines": 87,
    "createdAt": "2026-12-16T11:30:00.000Z",
    "updatedAt": "2026-12-16T11:30:00.000Z"
  }
}
```

Notes: tags are normalized (`"Security"` → `"security"`) and sorted; symbols are sorted by name. Repeating the exact same save returns `"status": "unchanged"` without rewriting the store. A wrong/outdated `expectedContentHash` fails with `CONTENT_HASH_MISMATCH`; an undefined tag fails with `UNDEFINED_TAGS`.

## 3. Fresh vs stale metadata

```jsonc
// get_file_metadata after the save above
{ "path": "src/auth/verify-token.ts" }
```

```json
{
  "ok": true,
  "found": true,
  "path": "src/auth/verify-token.ts",
  "metadata": { "kind": "code", "summary": "…", "symbols": ["…"], "tags": ["auth", "domain:auth", "security"], "language": "typescript", "contentHash": "4f1c…", "size": 2481, "lines": 87, "createdAt": "…", "updatedAt": "…" },
  "freshness": {
    "status": "fresh",
    "current": { "exists": true, "size": 2481, "lines": 87, "contentHash": "4f1c…" }
  },
  "hints": ["Metadata is fresh (content hash matches). Rely on it instead of reading the file unless you need implementation details."]
}
```

If someone edits the file, `freshness.status` becomes `"stale"` and `current.contentHash` is the new hash. Then:

1. Read the changed file (or the relevant parts).
2. Call `save_file_metadata` with the complete updated metadata and `expectedContentHash` = `current.contentHash`.
3. Response has `"status": "updated"` and `createdAt` is preserved while `updatedAt` changes.

If the tracked file was deleted, `freshness.status` is `"file_missing"` with `current: { "exists": false }`.

## 4. Search the index

```jsonc
// search_file_metadata
{ "tags": ["auth"], "symbolName": "verify", "kind": "code" }
```

```json
{
  "ok": true,
  "total": 1,
  "count": 1,
  "offset": 0,
  "limit": 20,
  "hasMore": false,
  "results": [
    {
      "path": "src/auth/verify-token.ts",
      "kind": "code",
      "summary": "Verifies RS256 JWTs and returns the validated payload. Exports verifyToken, AuthPayload and TokenError; rejects expired, malformed or wrongly signed tokens.",
      "tags": ["auth", "domain:auth", "security"],
      "symbolNames": ["AuthPayload", "TokenError", "verifyToken"],
      "symbolCount": 3,
      "updatedAt": "2026-12-16T11:30:00.000Z",
      "fileExists": true
    }
  ]
}
```

More filters: `query` (all whitespace-separated terms must appear in path, summary or symbol names, case/accent-insensitive), `pathPrefix`, `tagMatch: "any"`, `excludeTags`, `language`, `symbolKind`, `symbolExported`. Use `detail: "full"` to get complete metadata entries in each result and `limit`/`offset` to paginate (`limit` max 100). Follow up with `get_file_metadata` on promising paths to verify freshness.

## 5. Tag maintenance

```jsonc
// rename_tag — rename or merge across vocabulary and files
{ "from": "domain:auth", "to": "domain:identity" }
```

```json
{ "ok": true, "changed": true, "from": "domain:auth", "to": "domain:identity", "filesUpdated": 1, "mergedDefinition": false }
```

```jsonc
// delete_tag — refuses if in use unless removeFromFiles is true
{ "tag": "security" }
```

```json
{
  "ok": false,
  "error": {
    "code": "TAG_IN_USE",
    "message": "Tag \"security\" is used by 1 file(s) and cannot be deleted.",
    "details": { "tag": "security", "usageCount": 1, "files": ["src/auth/verify-token.ts"], "truncated": false },
    "hint": "Pass removeFromFiles: true to strip the tag from every file, or use rename_tag to merge it into another tag first."
  }
}
```

```jsonc
{ "tag": "security", "removeFromFiles": true }
// → { "ok": true, "deleted": true, "tag": "security", "filesUpdated": 1 }
```

## 6. Cleanup after deleting or moving files

```jsonc
// prune_file_metadata — preview then apply
{ "dryRun": true }
// → { "ok": true, "dryRun": true, "removed": ["src/old-token.ts"], "count": 1 }

{}
// → { "ok": true, "dryRun": false, "removed": ["src/old-token.ts"], "count": 1 }
```

`prune_file_metadata` removes entries whose path is no longer a regular file or is ignored by `.gitignore`. To remove one specific entry regardless of whether the file exists:

```jsonc
// delete_file_metadata
{ "path": "src/auth/verify-token.ts" }
// → { "ok": true, "deleted": true, "path": "src/auth/verify-token.ts", "fileStillExists": true, "hint": "The file still exists on disk; future agents will have to read it again before recreating its metadata." }
```

## 7. Validation failures

```json
{
  "ok": false,
  "error": {
    "code": "INVALID_METADATA",
    "message": "Metadata validation failed with 2 issue(s).",
    "details": {
      "issues": [
        { "field": "summary", "message": "Summary must not be empty (after trimming whitespace)." },
        { "field": "tags.0", "message": "Invalid tag \"Bad Tag!\". Tags must be lowercase, at most 50 characters and match ^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$ (e.g. \"auth\", \"domain:auth\")." }
      ]
    },
    "hint": "Fix the reported fields and call save_file_metadata again. Read the metadata_structure resource for constraints."
  }
}
```

Other common failures: `FILE_NOT_FOUND` (saving metadata for a missing file), `UNDEFINED_TAGS` (register tags with `define_tags`), `CONTENT_HASH_MISMATCH` (file changed; re-read and retry), `STORE_CORRUPT` (invalid `file-metadata.json`; restore from git). See `CONCEPT` for the full error code table.
