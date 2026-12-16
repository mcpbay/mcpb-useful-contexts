import { z } from "zod";
import {
  CONTENT_HASH_REGEX,
  FILE_KINDS,
  SYMBOL_KINDS,
} from "../shared/constants.ts";
import { analyzeFile } from "../shared/file-info.ts";
import { createGitIgnore } from "../shared/gitignore.ts";
import { assertNotReservedPath, resolveProjectPath } from "../shared/paths.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { parseWritableMetadata, type TStoredEntry } from "../shared/schemas.ts";
import { findEntryKey, hasOwn, mutateStore } from "../shared/store.ts";

// Loose objects: unknown/read-only fields (e.g. computed fields copied from get_file_metadata)
// are accepted and ignored instead of being rejected before the handler runs.
const inputSchema = z.looseObject({
  path: z.string().describe(
    "Path to the existing file, relative to the project root (forward slashes recommended).",
  ),
  kind: z.enum(FILE_KINDS).describe(
    'File category. "code" for source code, "test" for tests, "config" for configuration, "documentation" for docs, "data" for datasets/schemas, "style" for stylesheets, "build" for build/CI scripts, "asset" for static resources, "other" otherwise.',
  ),
  summary: z.string().describe(
    "Complete human-readable description of the file in one paragraph: what it contains, its functionality and key behavior. Whitespace is normalized. Max 1000 characters.",
  ),
  symbols: z.array(
    z.looseObject({
      name: z.string().describe(
        'Symbol name: identifier-like, optionally dotted for members (e.g. "verifyToken", "TokenService.verify").',
      ),
      kind: z.enum(SYMBOL_KINDS).describe("Kind of symbol."),
      exported: z.boolean().describe(
        "True if the symbol is part of the module's public/exported surface; false if it is internal.",
      ),
    }),
  ).describe(
    "Symbols defined by the file (functions, classes, interfaces, types, etc.). Required; use [] if the file defines none. Max 200; no duplicate name+kind.",
  ),
  tags: z.array(z.string()).describe(
    "Tags describing the file. Required; use [] for none. Tags must already exist in the vocabulary (define them with define_tags first). Max 20 per file.",
  ),
  expectedContentHash: z.string().optional().describe(
    'Optional sha256 hex digest (64 chars) of the file content the metadata was written from, e.g. from get_file_metadata. If the file changed since then, the save is rejected with CONTENT_HASH_MISMATCH.',
  ),
});

function isSameEntry(existing: TStoredEntry, candidate: TStoredEntry): boolean {
  return (
    existing.kind === candidate.kind &&
    existing.summary === candidate.summary &&
    existing.language === candidate.language &&
    existing.contentHash === candidate.contentHash &&
    existing.size === candidate.size &&
    existing.lines === candidate.lines &&
    JSON.stringify(existing.symbols) === JSON.stringify(candidate.symbols) &&
    JSON.stringify(existing.tags) === JSON.stringify(candidate.tags)
  );
}

export function toolMeta() {
  return {
    name: "save_file_metadata",
    title: "Save File Metadata",
    description:
      "Create or completely replace the metadata of an existing file. " +
      "Call it after reading or editing a file. " +
      "Files matched by .gitignore are ignored and rejected with GITIGNORED_PATH. " +
      "All writable fields are required: kind, summary, symbols and tags. " +
      "Tags are validated against the tag vocabulary: define missing tags with define_tags first, otherwise the call fails with UNDEFINED_TAGS. " +
      "Computed fields (language, contentHash, size, lines, timestamps) are always calculated by the tool. " +
      'Pass expectedContentHash (obtained from get_file_metadata) to ensure the metadata matches the current file content. ' +
      'Returns status "created", "updated" or "unchanged" (idempotent: identical metadata is not rewritten).',
    tags: ["write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const rawPath = args?.path;

    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
      throw new ToolError(
        "INVALID_INPUT",
        'Argument "path" must be a non-empty string.',
      );
    }

    const root = Deno.cwd();
    const resolved = resolveProjectPath(rawPath, root);
    assertNotReservedPath(resolved.relativePath);

    if (createGitIgnore(root).isIgnored(resolved.relativePath, false)) {
      throw new ToolError(
        "GITIGNORED_PATH",
        `The file "${resolved.relativePath}" is ignored by .gitignore.`,
        {
          hint: "Files matched by .gitignore cannot be tracked. Edit .gitignore if this file should be tracked.",
        },
      );
    }

    const writable = parseWritableMetadata(args ?? {});

    let expectedContentHash: string | undefined;

    if (args.expectedContentHash !== undefined) {
      if (typeof args.expectedContentHash !== "string") {
        throw new ToolError(
          "INVALID_INPUT",
          'Argument "expectedContentHash" must be a string when provided.',
        );
      }

      const normalizedHash = args.expectedContentHash.trim().toLowerCase()
        .replace(/^sha256:/, "");

      if (!CONTENT_HASH_REGEX.test(normalizedHash)) {
        throw new ToolError(
          "INVALID_INPUT",
          'Argument "expectedContentHash" must be a 64-character sha256 hex string (optionally prefixed with "sha256:").',
        );
      }

      expectedContentHash = normalizedHash;
    }

    let stat: Deno.FileInfo;

    try {
      stat = Deno.statSync(resolved.absolutePath);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) {
        throw new ToolError(
          "FILE_NOT_FOUND",
          `The file "${resolved.relativePath}" does not exist on disk.`,
          {
            hint: "Metadata can only be saved for existing files. Check the path.",
          },
        );
      }

      throw error;
    }

    if (!stat.isFile) {
      throw new ToolError(
        "NOT_A_FILE",
        `"${resolved.relativePath}" is not a regular file. Only files can be tracked.`,
      );
    }

    const analysis = await analyzeFile(resolved.absolutePath);

    if (
      expectedContentHash !== undefined &&
      expectedContentHash !== analysis.contentHash
    ) {
      throw new ToolError(
        "CONTENT_HASH_MISMATCH",
        "The file content changed after the metadata was written: expectedContentHash does not match the current file content.",
        {
          details: {
            expected: expectedContentHash,
            actual: analysis.contentHash,
          },
          hint: "Read the current file content again, update the metadata accordingly and call save_file_metadata again with the new expectedContentHash.",
        },
      );
    }

    type TSaveResult = {
      ok: true;
      status: "created" | "updated" | "unchanged";
      path: string;
      metadata: TStoredEntry;
    };

    const result = await mutateStore<TSaveResult>(root, (store) => {
      const undefinedTags = writable.tags.filter((tag) =>
        !hasOwn(store.tags, tag)
      );

      if (undefinedTags.length > 0) {
        throw new ToolError(
          "UNDEFINED_TAGS",
          `Tag(s) not defined in the vocabulary: ${
            undefinedTags.map((tag) => `"${tag}"`).join(", ")
          }.`,
          {
            details: { undefinedTags },
            hint: "Define each tag with define_tags (include a short description) or choose existing tags from list_tags, then call save_file_metadata again. See the tag_system resource.",
          },
        );
      }

      const existingKey = findEntryKey(store.files, resolved.relativePath);
      const key = existingKey ?? resolved.relativePath;
      const existing = existingKey ? store.files[existingKey] : undefined;
      const now = new Date().toISOString();

      const candidate: TStoredEntry = {
        kind: writable.kind,
        summary: writable.summary,
        symbols: writable.symbols,
        tags: writable.tags,
        language: analysis.language,
        contentHash: analysis.contentHash,
        size: analysis.size,
        lines: analysis.lines,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      if (existing && isSameEntry(existing, candidate)) {
        return {
          changed: false,
          value: {
            ok: true as const,
            status: "unchanged" as const,
            path: key,
            metadata: existing,
          },
        };
      }

      store.files[key] = candidate;

      return {
        changed: true,
        value: {
          ok: true as const,
          status: existing ? "updated" as const : "created" as const,
          path: key,
          metadata: candidate,
        },
      };
    });

    return result;
  } catch (error) {
    return toFailure(error);
  }
}
