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
  from: z.string().describe("Existing tag to rename (normalized before lookup)."),
  to: z.string().describe(
    "New tag name (normalized before use). If it already exists, both tags are merged into it.",
  ),
});

function requireValidTag(raw: string, field: string): string {
  const tag = normalizeTag(raw);

  if (!isValidTag(tag)) {
    throw new ToolError(
      "INVALID_INPUT",
      `Invalid tag "${raw}" in "${field}". Tags must be lowercase, at most ${LIMITS.TAG_MAX_LENGTH} characters and match ^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$ (e.g. "auth", "domain:auth").`,
      { details: { field, value: raw } },
    );
  }

  return tag;
}

export function toolMeta() {
  return {
    name: "rename_tag",
    title: "Rename Tag",
    description:
      'Rename a tag everywhere: in the tag vocabulary and in every file metadata entry that uses it. ' +
      'If the target tag already exists, the source tag is merged into it (the target definition is kept) and duplicate tags on files are collapsed. ' +
      'Use it to fix typos, unify synonyms or change a tag namespace. Fails with TAG_NOT_FOUND when the source tag is neither defined nor used. ' +
      "Entries whose paths are ignored by .gitignore are ignored. " +
      "Returns from, to, filesUpdated and mergedDefinition.",
    tags: ["tags"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    if (typeof args?.from !== "string") {
      throw new ToolError("INVALID_INPUT", 'Argument "from" must be a string.');
    }

    if (typeof args?.to !== "string") {
      throw new ToolError("INVALID_INPUT", 'Argument "to" must be a string.');
    }

    const from = requireValidTag(args.from, "from");
    const to = requireValidTag(args.to, "to");

    if (from === to) {
      return {
        ok: true,
        changed: false,
        from,
        to,
        filesUpdated: 0,
        mergedDefinition: false,
      };
    }

    const root = Deno.cwd();
    const result = await mutateStore(root, (store) => {
      const gitignore = createGitIgnore(root);
      const hasFromDefinition = hasOwn(store.tags, from);
      const hasToDefinition = hasOwn(store.tags, to);
      const filesUsingFrom = Object.keys(store.files)
        .filter((key) =>
          !gitignore.isIgnored(key, false) &&
          store.files[key]!.tags.includes(from)
        )
        .sort(compareStrings);

      if (!hasFromDefinition && filesUsingFrom.length === 0) {
        throw new ToolError(
          "TAG_NOT_FOUND",
          `Tag "${from}" is neither defined nor used by any tracked file.`,
          {
            hint: "Call list_tags to see the defined and used tags.",
          },
        );
      }

      const now = new Date().toISOString();
      let definitionChanged = false;
      let mergedDefinition = false;

      if (hasFromDefinition) {
        const fromDefinition = store.tags[from]!;

        if (hasToDefinition) {
          const toDefinition = store.tags[to]!;
          mergedDefinition = true;
          store.tags[to] = {
            description: toDefinition.description,
            createdAt: toDefinition.createdAt,
            updatedAt: now,
          };
        } else {
          store.tags[to] = {
            description: fromDefinition.description,
            createdAt: fromDefinition.createdAt,
            updatedAt: now,
          };
        }

        delete store.tags[from];
        definitionChanged = true;
      }

      for (const key of filesUsingFrom) {
        const entry = store.files[key]!;
        const newTags = Array.from(
          new Set(entry.tags.map((tag) => (tag === from ? to : tag))),
        ).sort(compareStrings);

        store.files[key] = {
          ...entry,
          tags: newTags,
          updatedAt: now,
        };
      }

      const changed = definitionChanged || filesUsingFrom.length > 0;

      return {
        changed,
        value: {
          ok: true as const,
          changed,
          from,
          to,
          filesUpdated: filesUsingFrom.length,
          mergedDefinition,
        },
      };
    });

    return result;
  } catch (error) {
    return toFailure(error);
  }
}
