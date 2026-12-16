import { z } from "zod";
import { analyzeFile } from "../shared/file-info.ts";
import { createGitIgnore } from "../shared/gitignore.ts";
import { assertNotReservedPath, resolveProjectPath } from "../shared/paths.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { findEntryKey, loadStore } from "../shared/store.ts";

const inputSchema = z.object({
  path: z.string().describe(
    "Path to the file, relative to the project root (forward slashes recommended). Absolute paths and file:// URIs inside the project are also accepted.",
  ),
});

export function toolMeta() {
  return {
    name: "get_file_metadata",
    title: "Get File Metadata",
    description:
      "ALWAYS call this before reading a project file directly. Returns the stored metadata (kind, summary, symbols, tags) and verifies freshness by comparing the stored contentHash with the current file content. " +
      "If found is true and freshness.status is \"fresh\", rely on the metadata instead of reading the file unless you need implementation details. " +
      "If found is false or freshness.status is \"stale\", read the file (or the relevant parts) and call save_file_metadata afterwards. " +
      "If freshness.status is \"file_missing\", the tracked file no longer exists. " +
      "Files matched by .gitignore are ignored and rejected with GITIGNORED_PATH. " +
      "The response also includes the current file's contentHash, size and lines, which you can pass as expectedContentHash to save_file_metadata.",
    tags: ["lookup", "write"],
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

    let stat: Deno.FileInfo | null = null;

    try {
      stat = Deno.statSync(resolved.absolutePath);
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) {
        throw error;
      }
    }

    if (stat && !stat.isFile) {
      throw new ToolError(
        "NOT_A_FILE",
        `"${resolved.relativePath}" is not a regular file. Only files can be tracked.`,
      );
    }

    const store = loadStore(root);
    const entryKey = findEntryKey(store.files, resolved.relativePath);

    if (entryKey) {
      const entry = store.files[entryKey]!;

      if (!stat) {
        return {
          ok: true,
          found: true,
          path: entryKey,
          metadata: entry,
          freshness: {
            status: "file_missing",
            current: { exists: false },
          },
          hints: [
            "The tracked file no longer exists on disk. If this is unexpected, report it; otherwise remove the entry with delete_file_metadata or prune_file_metadata.",
          ],
        };
      }

      const analysis = await analyzeFile(resolved.absolutePath);
      const isFresh = analysis.contentHash === entry.contentHash;

      return {
        ok: true,
        found: true,
        path: entryKey,
        metadata: entry,
        freshness: {
          status: isFresh ? "fresh" : "stale",
          current: {
            exists: true,
            size: analysis.size,
            lines: analysis.lines,
            contentHash: analysis.contentHash,
          },
        },
        hints: [
          isFresh
            ? "Metadata is fresh (content hash matches). Rely on it instead of reading the file unless you need implementation details."
            : "The file content changed since this metadata was saved. Read the file (or the relevant parts), then call save_file_metadata with updated metadata; pass expectedContentHash to guard against further changes.",
        ],
      };
    }

    if (!stat) {
      return {
        ok: true,
        found: false,
        path: resolved.relativePath,
        current: { exists: false },
        hints: [
          "The file does not exist on disk and has no metadata. Verify the path.",
        ],
      };
    }

    const analysis = await analyzeFile(resolved.absolutePath);

    return {
      ok: true,
      found: false,
      path: resolved.relativePath,
      current: {
        exists: true,
        language: analysis.language,
        size: analysis.size,
        lines: analysis.lines,
        contentHash: analysis.contentHash,
      },
      hints: [
        "No metadata exists for this file. Read the file, then call save_file_metadata with kind, summary, symbols and tags (define any new tags with define_tags first). Pass expectedContentHash from this response to guard against concurrent changes.",
      ],
    };
  } catch (error) {
    return toFailure(error);
  }
}
