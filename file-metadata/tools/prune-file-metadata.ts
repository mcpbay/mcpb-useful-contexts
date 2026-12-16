import { z } from "zod";
import { createGitIgnore } from "../shared/gitignore.ts";
import { toAbsoluteFromRelative } from "../shared/paths.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { compareStrings, type TStoreData } from "../shared/schemas.ts";
import { loadStore, mutateStore } from "../shared/store.ts";

const inputSchema = z.object({
  dryRun: z.boolean().optional().describe(
    "When true, only report which entries would be removed without modifying the store (default false).",
  ),
});

function targetIsFile(root: string, relativePath: string): boolean {
  try {
    return Deno.statSync(toAbsoluteFromRelative(root, relativePath)).isFile;
  } catch {
    return false;
  }
}

function findRemovableEntries(
  root: string,
  store: TStoreData,
): string[] {
  const gitignore = createGitIgnore(root);
  return Object.keys(store.files)
    .filter((relativePath) =>
      gitignore.isIgnored(relativePath, false) ||
      !targetIsFile(root, relativePath)
    )
    .sort(compareStrings);
}

export function toolMeta() {
  return {
    name: "prune_file_metadata",
    title: "Prune File Metadata",
    description:
      "Remove metadata entries whose tracked path no longer exists as a regular file on disk or is ignored by .gitignore. " +
      "Useful after deleting, moving or renaming files, or after adding generated files to .gitignore. " +
      'Pass dryRun: true to preview the paths that would be removed without changing the store. Returns removed (paths) and count.',
    tags: ["maintenance"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    if (args?.dryRun !== undefined && typeof args.dryRun !== "boolean") {
      throw new ToolError(
        "INVALID_INPUT",
        'Argument "dryRun" must be a boolean when provided.',
      );
    }

    const dryRun = args?.dryRun === true;
    const root = Deno.cwd();

    if (dryRun) {
      const store = loadStore(root);
      const missing = findRemovableEntries(root, store);

      return {
        ok: true,
        dryRun: true,
        removed: missing,
        count: missing.length,
      };
    }

    const result = await mutateStore(root, (store) => {
      const missing = findRemovableEntries(root, store);

      if (missing.length === 0) {
        return {
          changed: false,
          value: {
            ok: true as const,
            dryRun: false,
            removed: [] as string[],
            count: 0,
          },
        };
      }

      for (const relativePath of missing) {
        delete store.files[relativePath];
      }

      return {
        changed: true,
        value: {
          ok: true as const,
          dryRun: false,
          removed: missing,
          count: missing.length,
        },
      };
    });

    return result;
  } catch (error) {
    return toFailure(error);
  }
}
