# File Metadata Context

This context manages a shared, versioned metadata store (`file-metadata.json` at the project root) that describes the files of the project so AI agents can understand them without reading them in full.

## Mandatory workflow

1. **Before reading any project file directly**, call `get_file_metadata` with its path.
2. If `found: true` and `freshness.status === "fresh"`, trust the metadata. Read the file only if you need implementation details that the metadata does not cover.
3. If `found: false`: read the file, then call `save_file_metadata` with `kind`, `summary`, `symbols` and `tags`. Pass the `contentHash` returned by `get_file_metadata` as `expectedContentHash`.
4. If `freshness.status === "stale"`: the file changed since its metadata was saved. Read the file (or the relevant parts), then call `save_file_metadata` with the updated metadata.
5. If `freshness.status === "file_missing"`: the tracked file no longer exists; report it or remove the entry with `delete_file_metadata` / `prune_file_metadata`.
6. After creating or editing any file, save its metadata in the same task.
7. Before grepping or opening many files, use `search_file_metadata` (by text, tag, kind, language or symbol) to find candidates, then call `get_file_metadata` on the promising paths.
8. **Tags are a controlled vocabulary**: call `list_tags` first and `define_tags` for any new tag. `save_file_metadata` rejects undefined tags with `UNDEFINED_TAGS`.
9. Never store full source code, long logs or secrets (tokens, passwords, private keys) in metadata.
10. **Respect `.gitignore`**: files and directories matched by `.gitignore` (when present) are ignored. `get_file_metadata` and `save_file_metadata` reject them with `GITIGNORED_PATH`; `search_file_metadata`, `list_tags` usage counts and tag operations ignore stored entries for them; `prune_file_metadata` removes those entries.
