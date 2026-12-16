/**
 * Shared constants for the file-metadata context.
 * Keep METADATA_STRUCTURE.md and TAG_SYSTEM.md in sync with these values.
 */

export const SCHEMA_VERSION = 1;

/** Name of the shared metadata store, located at the project root (Deno.cwd()). */
export const STORE_FILENAME = "file-metadata.json";

/** Transient lock directory used to serialize mutations of the store. */
export const LOCK_DIR_NAME = ".file-metadata.lock";

/** Prefix of transient files used for atomic store writes. */
export const TEMP_FILE_PREFIX = "file-metadata.json.tmp-";

export const FILE_KINDS = [
  "code",
  "test",
  "config",
  "documentation",
  "data",
  "style",
  "build",
  "asset",
  "other",
] as const;

export type TFileKind = (typeof FILE_KINDS)[number];

export const SYMBOL_KINDS = [
  "function",
  "class",
  "interface",
  "type",
  "enum",
  "constant",
  "variable",
  "method",
  "component",
  "hook",
  "route",
  "endpoint",
  "schema",
  "section",
  "other",
] as const;

export type TSymbolKind = (typeof SYMBOL_KINDS)[number];

export const LIMITS = {
  PATH_MAX_LENGTH: 500,
  SUMMARY_MAX_LENGTH: 1000,
  SYMBOL_NAME_MAX_LENGTH: 150,
  SYMBOLS_MAX_COUNT: 200,
  TAGS_MAX_PER_FILE: 20,
  TAG_MAX_LENGTH: 50,
  TAG_DESCRIPTION_MAX_LENGTH: 300,
  DEFINE_TAGS_MAX_COUNT: 50,
  SEARCH_LIMIT_DEFAULT: 20,
  SEARCH_LIMIT_MAX: 100,
  COMPACT_SYMBOL_NAMES_MAX: 30,
  LOCK_RETRY_DELAY_MS: 40,
  LOCK_TIMEOUT_MS: 4000,
  LOCK_STALE_MS: 10000,
} as const;

/**
 * Tag format: lowercase segments of [a-z0-9-], optionally namespaced once with a colon.
 * Examples: "auth", "domain:auth", "layer:ui", "tech:deno".
 */
export const TAG_REGEX = /^[a-z0-9][a-z0-9-]*(?::[a-z0-9][a-z0-9-]*)?$/;

/**
 * Symbol name format: identifier-like name, optionally dotted (e.g. "ClassName.method").
 */
export const SYMBOL_NAME_REGEX = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;

/** Lowercase sha256 hex digest. */
export const CONTENT_HASH_REGEX = /^[0-9a-f]{64}$/;

export const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "jsx",
  ".json": "json",
  ".jsonc": "json",
  ".json5": "json",
  ".md": "markdown",
  ".mdx": "markdown",
  ".markdown": "markdown",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".toml": "toml",
  ".ini": "ini",
  ".cfg": "ini",
  ".env": "dotenv",
  ".css": "css",
  ".scss": "scss",
  ".sass": "sass",
  ".less": "less",
  ".html": "html",
  ".htm": "html",
  ".vue": "vue",
  ".svelte": "svelte",
  ".xml": "xml",
  ".svg": "svg",
  ".sql": "sql",
  ".graphql": "graphql",
  ".gql": "graphql",
  ".proto": "protobuf",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
  ".ps1": "powershell",
  ".bat": "batch",
  ".cmd": "batch",
  ".py": "python",
  ".rs": "rust",
  ".go": "go",
  ".java": "java",
  ".kt": "kotlin",
  ".rb": "ruby",
  ".php": "php",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".cs": "csharp",
  ".swift": "swift",
  ".dart": "dart",
  ".lua": "lua",
  ".r": "r",
  ".txt": "text",
};

export const LANGUAGE_BY_FILENAME: Record<string, string> = {
  "dockerfile": "dockerfile",
  "makefile": "makefile",
  "gnumakefile": "makefile",
  "cmakelists.txt": "cmake",
  ".gitignore": "gitignore",
  ".gitattributes": "gitattributes",
  ".editorconfig": "editorconfig",
  ".npmrc": "ini",
  ".env": "dotenv",
};
