---
name: metadata_structure
description: "Complete specification of the metadata schema to write with save_file_metadata (required/read-only fields, limits, enums, examples) and the file-metadata.json store format. Read after CONCEPT; required before calling save_file_metadata."
title: Metadata Structure
mimeType: text/markdown
tags: [lookup, write]
---

# Metadata Structure

## Store file

Location: `file-metadata.json` at the project root. It is shared and versioned with the repository.

```jsonc
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-16T12:00:00.000Z",
  "tags": {
    "auth": {
      "description": "Authentication, authorization, sessions, tokens and permissions",
      "createdAt": "2026-12-16T11:00:00.000Z",
      "updatedAt": "2026-12-16T11:00:00.000Z"
    }
  },
  "files": {
    "src/auth/verify-token.ts": {
      "kind": "code",
      "summary": "Verifies RS256 JWTs and returns the validated payload. Exports verifyToken, AuthPayload and TokenError; rejects expired, malformed or wrongly signed tokens.",
      "symbols": [
        { "name": "AuthPayload", "kind": "interface", "exported": true },
        { "name": "TokenError", "kind": "class", "exported": true },
        { "name": "verifyToken", "kind": "function", "exported": true }
      ],
      "tags": ["auth", "domain:auth", "security"],
      "language": "typescript",
      "contentHash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "size": 2481,
      "lines": 87,
      "createdAt": "2026-12-16T11:30:00.000Z",
      "updatedAt": "2026-12-16T11:30:00.000Z"
    }
  }
}
```

- `files` is keyed by the canonical project-relative POSIX path (the path is not duplicated inside the entry).
- `tags` is the controlled vocabulary. `save_file_metadata` rejects tags that are not defined here (see `TAG_SYSTEM`).
- Field order, file keys, symbol order and tag order are canonicalized by the tools; do not rely on hand-written ordering.

## File entry schema

### Writable fields (all required in `save_file_metadata`)

| Field | Type | Constraints |
|---|---|---|
| `kind` | string enum | One of the file kinds below. |
| `summary` | string | One-paragraph description of the file: what it contains, its functionality and key behavior. Required, 1–1000 characters **after** whitespace normalization (all whitespace runs become a single space and leading/trailing whitespace is removed). |
| `symbols` | array of objects | 0–200 items. Required; use `[]` when the file defines no symbols. Each item is `{ name, kind, exported }`, all three required (see below). |
| `tags` | array of strings | 0–20 tags **after** normalization and deduplication. Required; use `[]` for none. Every tag must exist in the vocabulary (define it with `define_tags` first). Stored sorted and deduplicated. |

`save_file_metadata` replaces the whole entry; it is not a partial patch. Always send all four fields.
Unknown top-level fields (for example computed fields copied from `get_file_metadata` or from a removed field such as `description`) are accepted and ignored; they are never stored.

### Symbol object

| Field | Type | Constraints |
|---|---|---|
| `name` | string | Required. Identifier-like, optionally dotted for members: `^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$` (e.g. `verifyToken`, `TokenService.verify`, `default`). Max 150 characters. No spaces, generics or other punctuation. |
| `kind` | string enum | Required. One of the symbol kinds below. |
| `exported` | boolean | Required. `true` if the symbol is part of the module's public/exported surface, `false` if it is internal. |

- Two symbols with the same `name` **and** `kind` are rejected as duplicates (`INVALID_METADATA`).
- Unknown fields inside a symbol are ignored and never stored.
- Symbols are stored sorted by `name`, then `kind`.

### Symbol kinds

| Kind | Use for |
|---|---|
| `function` | Standalone functions (including arrow functions assigned to a const/export). |
| `class` | Classes and class-like structures. |
| `interface` | Interfaces and structural contracts (e.g. TypeScript `interface`). |
| `type` | Type aliases and type definitions. |
| `enum` | Enumerations. |
| `constant` | Top-level immutable constants (e.g. `const MAX_RETRIES = 3`). |
| `variable` | Top-level mutable variables or module-level bindings. |
| `method` | Methods of a class/object that you choose to list individually (use a dotted name like `TokenService.verify`). |
| `component` | UI components (React/Vue/Svelte/etc.). |
| `hook` | Framework hooks (e.g. React hooks). |
| `route` | Page/route definitions. |
| `endpoint` | Server/API endpoint handlers. |
| `schema` | Data schemas (Zod, JSON Schema, database schemas, etc.). |
| `section` | Headings/anchors documented as symbols in a non-code file (e.g. Markdown). |
| `other` | Anything that fits none of the above. |

### File kinds

| Kind | Use for |
|---|---|
| `code` | Source code in any language. |
| `test` | Tests, test helpers, fixtures and test configuration. |
| `config` | Configuration files (JSON/YAML/TOML/env/rc files, etc.). |
| `documentation` | README, guides, Markdown docs, comments-heavy docs files. |
| `data` | Datasets, snapshots, static JSON/YAML/CSV data and data schemas. |
| `style` | Stylesheets (CSS/SCSS/Less) and style tokens. |
| `build` | Build scripts, bundler config, CI/CD workflows, tooling scripts. |
| `asset` | Static assets: images, fonts, icons, media. |
| `other` | Anything that fits none of the above (e.g. lockfiles). |

### Computed / read-only fields

Always calculated by the tools; never accepted from the caller:

| Field | Type | Meaning |
|---|---|---|
| `language` | string | Derived from the file name/extension (`unknown` when unrecognized). See the table below. |
| `contentHash` | string | Lowercase sha256 hex digest (64 chars) of the file content at save time. Used for freshness checks. |
| `size` | integer | File size in bytes. |
| `lines` | integer | Number of lines: newline count, plus one if the file is non-empty and does not end with a newline; `0` for an empty file. |
| `createdAt` | string | ISO-8601 UTC timestamp of the first save. |
| `updatedAt` | string | ISO-8601 UTC timestamp of the last actual change. |

### Language detection

| Language | Extensions / file names |
|---|---|
| `typescript` | `.ts`, `.mts`, `.cts` |
| `tsx` | `.tsx` |
| `javascript` | `.js`, `.mjs`, `.cjs` |
| `jsx` | `.jsx` |
| `json` | `.json`, `.jsonc`, `.json5` |
| `markdown` | `.md`, `.mdx`, `.markdown` |
| `yaml` | `.yml`, `.yaml` |
| `toml` | `.toml` |
| `ini` | `.ini`, `.cfg`, `.npmrc` |
| `dotenv` | `.env` |
| `css` / `scss` / `sass` / `less` | `.css` / `.scss` / `.sass` / `.less` |
| `html` | `.html`, `.htm` |
| `vue`, `svelte` | `.vue`, `.svelte` |
| `xml`, `svg` | `.xml`, `.svg` |
| `sql`, `graphql`, `protobuf` | `.sql`, `.graphql`/`.gql`, `.proto` |
| `shell`, `powershell`, `batch` | `.sh`/`.bash`/`.zsh`, `.ps1`, `.bat`/`.cmd` |
| `python`, `rust`, `go`, `java`, `kotlin`, `ruby`, `php` | `.py`, `.rs`, `.go`, `.java`, `.kt`, `.rb`, `.php` |
| `c`, `cpp`, `csharp` | `.c`/`.h`, `.cpp`/`.cc`/`.cxx`/`.hpp`, `.cs` |
| `swift`, `dart`, `lua`, `r` | `.swift`, `.dart`, `.lua`, `.r` |
| `text` | `.txt` |
| `dockerfile` | `Dockerfile`, `Dockerfile.*` |
| `makefile` | `Makefile`, `GNUmakefile` |
| `cmake` | `CMakeLists.txt` |
| `gitignore`, `gitattributes`, `editorconfig` | `.gitignore`, `.gitattributes`, `.editorconfig` |
| `unknown` | Anything else |

## Examples

### TypeScript module (`src/auth/verify-token.ts`)

```json
{
  "path": "src/auth/verify-token.ts",
  "kind": "code",
  "summary": "Verifies RS256 JWTs and returns the validated payload. Exports verifyToken, AuthPayload and TokenError; rejects expired, malformed or wrongly signed tokens and checks the issuer against the configured allowlist.",
  "symbols": [
    { "name": "AuthPayload", "kind": "interface", "exported": true },
    { "name": "TokenError", "kind": "class", "exported": true },
    { "name": "verifyToken", "kind": "function", "exported": true }
  ],
  "tags": ["auth", "domain:auth", "security"]
}
```

### Configuration file (`config/database.yaml`)

```json
{
  "path": "config/database.yaml",
  "kind": "config",
  "summary": "Database connection settings per environment (development, staging, production): host, port, pool size and SSL mode. Read by the config loader at startup; secrets are referenced through environment variable placeholders, never stored here.",
  "symbols": [],
  "tags": ["config", "data"]
}
```

### Documentation (`docs/architecture.md`)

```json
{
  "path": "docs/architecture.md",
  "kind": "documentation",
  "summary": "Describes the system architecture: frontend, backend and database layers, request flow, deployment topology and key design decisions. Main sections cover context loading, tool execution and storage.",
  "symbols": [
    { "name": "ContextLoading", "kind": "section", "exported": false },
    { "name": "SystemOverview", "kind": "section", "exported": false }
  ],
  "tags": ["docs", "layer:infra"]
}
```

## Validation rules summary

- All four writable fields are required; missing fields produce `INVALID_METADATA` with `details.issues`.
- `summary` is normalized (whitespace collapsed) before length checks.
- Tags are normalized (see `TAG_SYSTEM`) before format, count and vocabulary checks.
- Symbols are trimmed; invalid names, unknown kinds, more than 200 symbols or duplicate name+kind produce `INVALID_METADATA`.
- `path` must point to an existing regular file; nonexistent files produce `FILE_NOT_FOUND`, directories produce `NOT_A_FILE`.
- Paths outside the project, symlink escapes, reserved paths (`file-metadata.json`, `.file-metadata.lock/`, temp store files) and paths matched by `.gitignore` (`GITIGNORED_PATH`) are rejected.
- `save_file_metadata` recomputes `contentHash`, `size`, `lines` and `language` every time; passing unexpected `expectedContentHash` produces `CONTENT_HASH_MISMATCH`.
- If the resulting entry is identical to the stored one (ignoring timestamps) the call returns `status: "unchanged"` and does not rewrite the store.
