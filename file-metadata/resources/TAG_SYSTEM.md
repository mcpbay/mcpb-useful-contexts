---
name: tag_system
description: "Tag vocabulary rules and workflow: normalization, namespaces, strict registry (define before use), filtering semantics, lifecycle tools and the recommended starter dictionary. Read after CONCEPT before calling define_tags, rename_tag, delete_tag or save_file_metadata."
title: Tag System
mimeType: text/markdown
tags: [tags, write]
---

# Tag System

Tags are a **controlled vocabulary** shared by the whole project. They are meant to classify files by cross-cutting concerns so agents can filter the index (`search_file_metadata`) instead of reading files.

## Format and normalization

Before being validated, stored or used as a filter, every tag is normalized:

1. Trim and lowercase.
2. Remove spaces around `:` (so `Domain: Auth` becomes `domain:auth`).
3. Replace runs of whitespace or `_` with `-`.
4. Collapse repeated hyphens.

The normalized tag must then satisfy:

- **Regex**: `^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$`
- **Length**: 1–50 characters.
- **One namespace level at most**: an optional single `:` separating namespace and value (`domain:auth`). `a:b:c` is invalid.
- **Max 20 tags per file** (after normalization and deduplication). Tags are stored sorted alphabetically, without duplicates.

Examples:

- Valid as written: `auth`, `domain:auth`, `layer:ui`, `tech:deno`, `legacy`.
- Valid after normalization: `domain: auth` → `domain:auth`, `auth_service` → `auth-service`, `Domain Auth` → `domain-auth`.
- Invalid even after normalization: `domain: auth!:` (disallowed `!`), `-auth` (leading hyphen), `a:b:c` (more than one namespace level), or anything longer than 50 characters.

## Strict registry workflow

The vocabulary lives in `file-metadata.json` under `tags` (each entry has `description`, `createdAt`, `updatedAt`). **Tags are not auto-registered.**

1. Call `list_tags` to see defined tags and their usage counts. Results are `{ name, description, defined, usageCount }`, sorted by usage descending then name.
2. If a file needs a tag that does not exist, register it with `define_tags`:
   ```json
   {
     "tags": [
       { "name": "auth", "description": "Authentication, authorization, sessions, tokens and permissions" }
     ]
   }
   ```
   You can define up to 50 tags per call. Re-defining an existing tag with a different description updates it; with the same description it is a no-op.
3. Save the file metadata with `save_file_metadata`. If any tag is not defined, the call fails with `UNDEFINED_TAGS` and `details.undefinedTags` lists the missing ones. Define them and retry.

All tag inputs to `define_tags`, `rename_tag`, `delete_tag` and to the filters of `search_file_metadata` are normalized before validation/matching. Filtering by a tag that is not in the vocabulary is not an error: it simply matches nothing.

## Filtering semantics (`search_file_metadata`)

- `tags` + `tagMatch: "all"` (default): the file must have **every** listed tag.
- `tags` + `tagMatch: "any"`: the file must have **at least one** listed tag.
- `excludeTags`: files having **any** of these tags are excluded; exclusion takes precedence over `tags`.
- Tag filters combine with every other filter (`query`, `pathPrefix`, `kind`, `language`, symbol filters) using AND.

## Namespaces and recommended starter dictionary

Use namespaces to group tags by dimension. Only one namespace level is allowed:

- `domain:<area>` — business domain: `domain:auth`, `domain:billing`, `domain:catalog`, ...
- `layer:<layer>` — architectural layer: `layer:ui`, `layer:domain`, `layer:application`, `layer:infra`, ...
- `tech:<name>` — technology: `tech:deno`, `tech:react`, `tech:postgres`, ...

Plain tags recommended for common cross-cutting concerns:

| Tag | Description |
|---|---|
| `api` | HTTP/RPC endpoints, API clients and request/response contracts |
| `auth` | Authentication, authorization, sessions, tokens and permissions |
| `ui` | User interface components, styles, layouts and rendering |
| `state` | State management and data flow |
| `data` | Data access, models, persistence and queries |
| `config` | Configuration loading and settings |
| `infra` | Infrastructure, deployment, CI/CD and build tooling |
| `security` | Security-sensitive logic such as validation, crypto and sanitization |
| `validation` | Input and schema validation |
| `logging` | Logging, tracing and error reporting |
| `testing` | Test helpers, fixtures and test setup |
| `generated` | Generated code or data; do not edit manually |
| `deprecated` | Scheduled for removal |
| `legacy` | Legacy code kept for compatibility |
| `experimental` | Experimental and unstable |

This dictionary is a recommendation, not preloaded vocabulary. Define only the tags you actually use (batching them in `define_tags`); adapt descriptions to the project's conventions.

Guidelines:

- Prefer reusing an existing tag over creating a near-synonym (`ui` vs `frontend`, `auth` vs `authentication`). Check `list_tags` first.
- Tags describe concerns, not file kinds (use the `kind` field for code/config/docs/test/etc.) and not technologies when that adds no filtering value.
- Typically 1–5 tags per file; never tag a file with everything.

## Lifecycle operations

Entries whose paths are matched by `.gitignore` are ignored by `list_tags` usage counts, `rename_tag` and `delete_tag`; `prune_file_metadata` removes them.

- **Update a description**: `define_tags` with the same name and a new description.
- **Rename / merge**: `rename_tag({ from, to })` renames the tag in the vocabulary and in every file entry.
  - If `to` does not exist, the definition moves to `to`.
  - If `to` already exists, the source definition is merged into it (`mergedDefinition: true`), the target description/creation date are kept, and duplicate tags on files are collapsed.
  - Fails with `TAG_NOT_FOUND` if `from` is neither defined nor used by any file. Returns `from`, `to`, `filesUpdated`, `mergedDefinition`.
- **Delete**: `delete_tag({ tag, removeFromFiles? })`.
  - If the tag is still used by files and `removeFromFiles` is not `true`, the call fails with `TAG_IN_USE` (`details.usageCount`, `details.files`).
  - With `removeFromFiles: true`, the tag is stripped from every file entry (entries' `updatedAt` is refreshed) and its definition is deleted.
  - Deleting a tag that is neither defined nor used returns `deleted: false` without error.
  - To merge instead of deleting, use `rename_tag` first.
- A tag with `defined: false` in `list_tags` means it is used by files but has no definition (this can only happen if `file-metadata.json` was edited by hand); register it with `define_tags`.
