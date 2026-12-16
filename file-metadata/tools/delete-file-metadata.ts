import { z } from "zod";
import {
  assertNotReservedPath,
  resolveProjectPath,
  toAbsoluteFromRelative,
} from "../shared/paths.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { findEntryKey, mutateStore } from "../shared/store.ts";

const inputSchema = z.object({
  path: z.string().describe(
    "Path of the tracked file whose metadata entry should be removed, relative to the project root.",
  ),
});

function targetExists(root: string, relativePath: string): boolean {
  try {
    Deno.statSync(toAbsoluteFromRelative(root, relativePath));
    return true;
  } catch {
    return false;
  }
}

export function toolMeta() {
  return {
    name: "delete_file_metadata",
    title: "Delete File Metadata",
    description:
      "Remove the metadata entry of one file from the shared store. " +
      "Use it when a file was deleted or when its metadata should be discarded; to remove all entries whose files no longer exist, use prune_file_metadata instead. " +
      'Returns deleted: false when there was no entry for the path. Also reports fileStillExists.',
    tags: ["maintenance"],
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

    const result = await mutateStore(root, (store) => {
      const key = findEntryKey(store.files, resolved.relativePath);

      if (!key) {
        return {
          changed: false,
          value: {
            ok: true as const,
            deleted: false,
            path: resolved.relativePath,
            fileStillExists: targetExists(root, resolved.relativePath),
          },
        };
      }

      delete store.files[key];
      const fileStillExists = targetExists(root, key);
      const value: Record<string, unknown> = {
        ok: true as const,
        deleted: true,
        path: key,
        fileStillExists,
      };

      if (fileStillExists) {
        value.hint =
          "The file still exists on disk; future agents will have to read it again before recreating its metadata.";
      }

      return { changed: true, value };
    });

    return result;
  } catch (error) {
    return toFailure(error);
  }
}
