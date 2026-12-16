import { z } from "zod";
import { LIMITS } from "../shared/constants.ts";
import { createGitIgnore } from "../shared/gitignore.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import {
  compareStrings,
  isValidTag,
  normalizeTag,
} from "../shared/schemas.ts";
import { hasOwn, mutateStore } from "../shared/store.ts";

const inputSchema = z.object({
  tag: z.string().describe("Tag to delete (normalized before lookup)."),
  removeFromFiles: z.boolean().optional().describe(
    "Required to be true when the tag is still used by files: strips the tag from every entry before deleting its definition (default false).",
  ),
});

export function toolMeta() {
  return {
    name: "delete_tag",
    title: "Delete Tag",
    description:
      "Delete a tag definition from the vocabulary. " +
      "If the tag is still used by any file, the call fails with TAG_IN_USE unless removeFromFiles is true, in which case the tag is also stripped from every file entry. " +
      "Entries whose paths are ignored by .gitignore are ignored. " +
      "To merge a tag into another instead of removing it, use rename_tag. " +
      "Returns deleted (whether a definition existed), tag and filesUpdated.",
    tags: ["tags"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    if (typeof args?.tag !== "string") {
      throw new ToolError("INVALID_INPUT", 'Argument "tag" must be a string.');
    }

    if (
      args.removeFromFiles !== undefined &&
      typeof args.removeFromFiles !== "boolean"
    ) {
      throw new ToolError(
        "INVALID_INPUT",
        'Argument "removeFromFiles" must be a boolean when provided.',
      );
    }

    const tag = normalizeTag(args.tag);

    if (!isValidTag(tag)) {
      throw new ToolError(
        "INVALID_INPUT",
        `Invalid tag "${args.tag}". Tags must be lowercase, at most ${LIMITS.TAG_MAX_LENGTH} characters and match ^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$ (e.g. "auth", "domain:auth").`,
        { details: { field: "tag", value: args.tag } },
      );
    }

    const removeFromFiles = args.removeFromFiles === true;

    const root = Deno.cwd();
    const result = await mutateStore(root, (store) => {
      const gitignore = createGitIgnore(root);
      const hasDefinition = hasOwn(store.tags, tag);
      const filesUsingTag = Object.keys(store.files)
        .filter((key) =>
          !gitignore.isIgnored(key, false) &&
          store.files[key]!.tags.includes(tag)
        )
        .sort(compareStrings);

      if (!hasDefinition && filesUsingTag.length === 0) {
        return {
          changed: false,
          value: {
            ok: true as const,
            deleted: false,
            tag,
            filesUpdated: 0,
          },
        };
      }

      if (filesUsingTag.length > 0 && !removeFromFiles) {
        throw new ToolError(
          "TAG_IN_USE",
          `Tag "${tag}" is used by ${filesUsingTag.length} file(s) and cannot be deleted.`,
          {
            details: {
              tag,
              usageCount: filesUsingTag.length,
              files: filesUsingTag.slice(0, 20),
              truncated: filesUsingTag.length > 20,
            },
            hint: "Pass removeFromFiles: true to strip the tag from every file, or use rename_tag to merge it into another tag first.",
          },
        );
      }

      const now = new Date().toISOString();

      if (hasDefinition) {
        delete store.tags[tag];
      }

      for (const key of filesUsingTag) {
        const entry = store.files[key]!;
        store.files[key] = {
          ...entry,
          tags: entry.tags.filter((entryTag) => entryTag !== tag),
          updatedAt: now,
        };
      }

      const changed = hasDefinition || filesUsingTag.length > 0;

      return {
        changed,
        value: {
          ok: true as const,
          deleted: hasDefinition,
          tag,
          filesUpdated: filesUsingTag.length,
        },
      };
    });

    return result;
  } catch (error) {
    return toFailure(error);
  }
}
