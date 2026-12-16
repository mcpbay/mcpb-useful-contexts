---
name: writing_guidelines
description: "Best practices for writing useful file metadata: what belongs in the summary, which symbols to list, how to choose tags and what must never be stored. Read after CONCEPT and before calling save_file_metadata."
title: Writing Guidelines
mimeType: text/markdown
tags: [write]
---

# Writing Guidelines

High-quality metadata lets another agent decide, without opening the file, whether it needs the file at all. Keep entries concise, factual and oriented to behavior.

## Summary

The `summary` is the only narrative field: it must let a reader understand what the file is and what it does.

- **Aim for 1–3 sentences** (up to 1000 characters after whitespace normalization; whitespace is collapsed to single spaces).
- Cover: **what** the file contains, **its main functionality/responsibility**, and **notable behavior or constraints** (side effects, framework, important exports, error behavior, whether it is generated).
- Write from a reader's perspective: "Verifies RS256 JWTs and returns the validated payload; rejects expired or malformed tokens."
- Mention the most important symbols by name so full-text search finds them.
- Write the summary in the same language the user or project uses for documentation; be consistent within the store.
- **Avoid**:
  - vague filler ("This file contains code", "Utility functions");
  - line-by-line narration of the imports or every statement;
  - pasted source code, stack traces or long logs;
  - secrets or credentials (tokens, passwords, connection strings, private keys) — the store is committed to git;
  - instructions for the AI itself ("TODO: review this") rather than facts about the file.

## Symbols

List the symbols that matter to understand or use the file:

- Include **all exported/public symbols** (`exported: true`).
- Include **important internal symbols** (`exported: false`) when they carry meaningful logic (e.g. a large internal helper class), but skip trivial local helpers.
- Use the correct `kind` (see `METADATA_STRUCTURE` for the enum).
- For members of classes/objects, use a dotted name (`TokenService.verify`) with `kind: "method"`; use `constant`, `variable` or `other` for fields/properties when you choose to list them.
- Use bare identifier-like names: no generics (`foo<T>`), no parameter lists, no spaces, no parentheses.
- Do not duplicate the same `name` + `kind`.
- For non-code files use `symbols: []`, or `kind: "section"` for major documented headings/sections when useful.
- Files with no defined symbols (e.g. side-effect-only entry points) still require the `symbols` field: use `[]`.

## Tags

- Tags classify **cross-cutting concerns** (domain, layer, technology, status), not the file kind (kind is already a field).
- **Reuse existing tags**: call `list_tags` before deciding. Prefer an existing tag over a near-synonym.
- **Register new tags first** with `define_tags` (name + description), then save the file. `save_file_metadata` fails with `UNDEFINED_TAGS` otherwise.
- Use namespaces for structure: `domain:<area>` (business domain), `layer:<layer>` (architecture layer), `tech:<name>` (technology). Plain tags for conventions like `generated`, `legacy`, `deprecated`, `experimental`.
- Keep it focused: typically 1–5 tags per file, at most 20. Do not tag every file with everything.
- Choose tags that someone would actually filter by. See `TAG_SYSTEM` for the recommended starter dictionary.

## Choosing `kind`

- `code` for source modules; `test` for anything test-related; `config` for configuration files; `documentation` for prose docs; `data` for datasets/static data; `style` for stylesheets; `build` for build/CI/tooling configs and scripts; `asset` for static binary assets; `other` for lockfiles and anything else.

## Updating and maintaining metadata

- **After reading an untracked file**: call `save_file_metadata` with the complete metadata. Pass `expectedContentHash` from `get_file_metadata` so the save fails if the file changed in between.
- **After editing a file**: call `save_file_metadata` again with the full updated metadata (the tool replaces the entry, it is not a patch). The content hash is recalculated automatically.
- **When `get_file_metadata` reports `stale`**: re-read the file before updating; do not save metadata for content you have not seen. `expectedContentHash` protects against races.
- **When a file is deleted or renamed**: use `delete_file_metadata` for the old path (and save metadata for the new path if tracked); `prune_file_metadata` cleans up entries whose files no longer exist or are ignored by `.gitignore`.
- **When a path is matched by `.gitignore`**: do not track it. `get_file_metadata` and `save_file_metadata` reject it with `GITIGNORED_PATH`; use `prune_file_metadata` to remove previously saved metadata for ignored paths.
- **When tags change**: update definitions with `define_tags`, rename across the store with `rename_tag`, delete unused ones with `delete_tag`.
- **Do not** hand-edit `file-metadata.json` in normal work; use the tools so validation, hashing, locking and canonical formatting are applied. If you must fix the file manually, keep it valid JSON matching the schema, otherwise every tool will report `STORE_CORRUPT`.
