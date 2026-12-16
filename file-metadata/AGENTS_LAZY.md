# File Metadata Context — Lazy Instructions

This context is loaded through its shared category tags `files` and `metadata`. Narrow it with item tags (combined with AND): `lookup` for reading or searching metadata, `write` for saving metadata (includes the tag tools needed to register new tags), `tags` for managing the controlled tag vocabulary, and `maintenance` for deleting or pruning entries. Files and directories matched by `.gitignore` (if present) are ignored.

## Available resources

- **CONCEPT** — Core concepts, store architecture, freshness model, result envelope and error codes. Read first before using any tool.
- **METADATA_STRUCTURE** — Complete specification of the metadata schema (fields, limits, enums, computed fields, examples) and the store format. Read after CONCEPT; **required before calling `save_file_metadata`.**
- **WRITING_GUIDELINES** — How to write useful summaries, choose symbols and tags, and what must never be stored. Read after CONCEPT and before calling `save_file_metadata`.
- **TAG_SYSTEM** — Tag normalization, namespaces, strict registry workflow, filtering semantics and the recommended starter dictionary. Read after CONCEPT before calling `define_tags`, `rename_tag`, `delete_tag` or `save_file_metadata`.
- **WORKFLOWS** — End-to-end examples of tool calls and responses for lookup, write, tag-management and maintenance workflows. Read after CONCEPT when you need concrete call sequences.

## Available tools

- **get_file_metadata** — Read the metadata of one file and verify its freshness. Files matched by `.gitignore` are rejected with `GITIGNORED_PATH`.
- **search_file_metadata** — Find tracked files by text, path prefix, tag, kind, language or symbol. Hidden `.gitignore` entries are excluded.
- **save_file_metadata** — Create or replace the metadata of an existing file. Files matched by `.gitignore` are rejected with `GITIGNORED_PATH`.
- **delete_file_metadata** — Remove the metadata entry of one file.
- **prune_file_metadata** — Remove entries whose files no longer exist or are ignored by `.gitignore`.
- **list_tags** — List the tag vocabulary with usage counts.
- **define_tags** — Create or update tag definitions.
- **rename_tag** — Rename or merge a tag across the vocabulary and all files.
- **delete_tag** — Delete a tag definition (optionally stripping it from files).
