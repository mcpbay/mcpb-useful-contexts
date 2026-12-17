# MCPBay Useful Contexts

A collection of MCP contexts for AI agents, built with `@mcpbay/contexts-manager` and served through the MCPBay MCP server. Each context provides a focused set of tools and documentation resources for working with code, environment files, file metadata, Git repositories and JSON data.

All tools return a structured envelope (`{ ok: true, ... }` or `{ ok: false, error: { code, message, details?, hint? } }`), operate inside the project root, use project-relative paths and respect `.gitignore` rules where applicable.

## Loading contexts

Contexts can be loaded with `mcpb_load_contexts`, filtered by context name or tags. Multiple tags are combined with AND semantics.

| Context | Tags |
|---|---|
| `code-search` | `code`, `search` |
| `env-toolkit` | `env`, `config` |
| `file-metadata` | `files`, `metadata` |
| `git-toolkit` | `git` |
| `json-toolkit` | `json`, `data` |

No context defines prompts.

## code-search

Explore and search project files with compact, bounded output. Generated and vendored directories are skipped by default, and `.gitignore` rules are always applied.

### Tools

| Tool | Description |
|---|---|
| `project_overview` | Summarizes the project stack, package managers, top-level layout, manifest/config/doc/entry-point/CI files, scripts and dependencies. |
| `list_files` | Lists project-relative files with glob include/exclude filters and offset/limit pagination. |
| `search_text` | Searches file contents with regex or literal patterns, returning results grouped by file with line and column locations, optional context lines and cursor pagination. |
| `file_slice` | Reads a bounded range of lines from a file with line clipping and `nextStartLine` pagination. |

### Resources

| Resource | Description |
|---|---|
| `CONCEPT` | Core concepts: purpose, tools, bounds and pagination, error envelope and path rules. Read first. |
| `SEARCH_AND_GLOBS` | Glob syntax, default excluded directories, search rules, result fields and truncation behavior. |
| `TOOL_REFERENCE` | Arguments, defaults, responses and error codes for all four tools. |
| `WORKFLOWS` | Concrete call sequences for orienting in a repository, finding symbols and strings, and reading needed line ranges. |

## env-toolkit

Inspect, read, compare, update and safely use `.env` files without exposing secret values to the session. Keys whose names contain `SECRET` (case-insensitive) are treated as secret: their values are never returned, only used through approved `env_run` calls or generated without being shown. All other keys are readable. Writes are append-only and atomic.

### Tools

| Tool | Description |
|---|---|
| `env_keys` | Lists key names with secret classification, set/empty state, line numbers, duplicates and file SHA-256. Optionally compares against another `.env*` file such as `.env.example` to report missing, extra and empty keys. Never returns values. |
| `env_get` | Returns the value of a non-secret key. Refuses secret keys with `SECRET_VALUE_PROTECTED`. |
| `env_equals` | Checks exact, case-sensitive equality of a non-secret key against an expected value using constant-time comparison and returns only a boolean. |
| `env_set` | Appends a new key or updates an existing one without deleting comments or keys. Secret keys can only be generated with `generate: true`. Supports `dryRun` and `expectedSha256` guards and never returns the written value. |
| `env_run` | Runs an allowed executable without a shell using an `argv` array, expanding `$NAME` / `${NAME}` placeholders from the selected `.env` file and redacting secrets from output. Requires user approval. |

### Resources

| Resource | Description |
|---|---|
| `CONCEPT` | Core model: `SECRET` naming convention, public vs. secret keys, append-only writes and tool selection. Read first. |
| `ENV_SYNTAX` | Supported `.env` syntax, quoting, escapes, comments, duplicates, encoding and write/line-ending semantics. |
| `SECURITY_MODEL` | Security guarantees and limits: redaction coverage, approval requirements, exfiltration risks, audit trail and file restrictions. |
| `TOOL_REFERENCE` | Arguments, defaults, responses and error codes for all five tools. |
| `WORKFLOWS` | Concrete call sequences for inspecting env files, rotating secrets, comparing values, running commands with placeholders and guarding edits. |

## file-metadata

Maintains a shared, version-controlled metadata file describing project files so agents can understand contents and symbols without reading whole files. Includes a strict metadata schema, a controlled tag vocabulary and content-hash freshness verification.

### Tools

| Tool | Description |
|---|---|
| `get_file_metadata` | Returns the stored metadata of a file together with a freshness check (`fresh`, `stale` or `file_missing`). |
| `search_file_metadata` | Searches tracked files by text, path prefix, tag, kind, language or symbol. |
| `save_file_metadata` | Creates or replaces the metadata of an existing file, computing hash, size, line count and language automatically. Validates the schema and tags and supports `expectedContentHash` conflict detection. |
| `delete_file_metadata` | Removes the metadata entry of one file. |
| `prune_file_metadata` | Removes entries whose files no longer exist or are ignored by `.gitignore`. |
| `list_tags` | Lists the tag vocabulary with usage counts and definitions. |
| `define_tags` | Creates or updates tag definitions in the controlled vocabulary. |
| `rename_tag` | Renames or merges a tag across the vocabulary and all file entries. |
| `delete_tag` | Deletes a tag definition, optionally stripping it from all files. |

### Resources

| Resource | Description |
|---|---|
| `CONCEPT` | Core concepts: metadata-first workflow, shared store, freshness model, result envelope and error codes. Read first. |
| `METADATA_STRUCTURE` | Complete metadata schema, limits, enums, examples and store format. Required before calling `save_file_metadata`. |
| `WRITING_GUIDELINES` | Best practices for writing summaries, choosing symbols and tags, and what must never be stored. |
| `TAG_SYSTEM` | Tag normalization, namespaces, strict registry workflow, filtering semantics and lifecycle tools. |
| `WORKFLOWS` | Worked examples for lookup, write, tag-management and maintenance workflows. |

## git-toolkit

Structured, bounded Git operations with parsed output, truncation metadata, clear error codes and guarded writes. The context provides no push, reset, rebase or force operations.

### Tools

| Tool | Description |
|---|---|
| `git_status` | Shows branch, clean state, counts and staged, unstaged, untracked and conflicted entries. |
| `git_diff` | Returns a parsed diff with hunks, additions/deletions and summary, supporting staged diffs, refs, paths and output bounds. |
| `git_log` | Pages commit history with filters by ref, path, author, date range and message pattern. |
| `git_show` | Shows commit details and optionally the parsed patch with bounded output. |
| `git_blame` | Returns line-by-line blame information with commit metadata and pagination. |
| `git_stage` | Stages specified project-relative paths, with optional `dryRun`. |
| `git_unstage` | Unstages specified project-relative paths. |
| `git_commit` | Commits staged changes with optional `dryRun`, `expectedHead` guard, hook skipping and empty commit allowance. |

### Resources

| Resource | Description |
|---|---|
| `CONCEPT` | Core concepts: tool groups, output bounds, ref/path safety, error envelope and repository requirements. Read first. |
| `DIFF_AND_HISTORY` | Status codes, diff schema, truncation and stat semantics, commit fields and blame format. |
| `SAFE_WRITES` | Guardrails and semantics for staging, unstaging and committing, including validation, hooks and recovery hints. |
| `TOOL_REFERENCE` | Arguments, defaults, responses and error codes for all eight tools. |
| `WORKFLOWS` | Concrete call sequences for reviewing changes, inspecting commits, tracing code with blame and committing safely. |

## json-toolkit

Read, search, validate, edit, format and convert JSON data from inline values or files. Supports small and large files with bounded-memory streaming, lossless number handling, exact paths, formatting-preserving edits and atomic writes. All JSON tools accept exactly one of `data` or `file` where applicable, and `path` always denotes a JSON location.

### Tools

| Tool | Description |
|---|---|
| `json_validate` | Validates a JSON file and reports its format, size, SHA-256, root structure and any syntax error location. |
| `json_keys` | Lists direct keys of an object at a path with regex and value predicates, previews and cursor pagination. |
| `json_read` | Reads a value at a path in summary or full view with size guards and pagination. |
| `json_find` | Searches values by key, key pattern or value predicate in `first`, `last`, `all` or `count` mode. |
| `json_set` | Sets a value at an exact path, optionally creating parent objects, preserving untouched bytes when editing files. |
| `json_remove` | Removes multiple exact paths from a document with conflict and missing-path handling. |
| `json_patch` | Applies ordered RFC 6902-style operations (`add`, `remove`, `replace`, `move`, `copy`, `test`) atomically. |
| `json_format` | Pretty-prints or minifies JSON for inline data or files. |
| `json_convert` | Converts between JSON, YAML, XML and CSV from inline data, inline text or files. |

File writes require `outputPath` and support `overwrite`, `expectedSha256` and `dryRun`. Files matched by `.gitignore` are rejected with `GITIGNORED_PATH`.

### Resources

| Resource | Description |
|---|---|
| `CONCEPT` | Core model: inline data vs. files, reads vs. writes, lossless numbers, paths, atomic operations and tool selection. Read first. |
| `CONVERSIONS` | Mapping rules, options, limits and lossy cases for converting between JSON, YAML, XML and CSV. |
| `FILES_AND_LARGE_DATA` | File write contract, atomicity, streaming behavior, formatting preservation, limits and safety rules. |
| `PATHS_AND_MATCHING` | Path addressing, `where` predicates, search modes, pagination and preview interpretation. |
| `TOOL_REFERENCE` | Parameters, responses and error codes for all nine tools. |
| `WORKFLOWS` | End-to-end recipes for exploring, searching, editing, patching, formatting and converting JSON. |
