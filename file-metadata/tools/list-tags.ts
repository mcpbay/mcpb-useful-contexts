import { z } from "zod";
import { createGitIgnore } from "../shared/gitignore.ts";
import { toFailure } from "../shared/result.ts";
import { compareStrings } from "../shared/schemas.ts";
import { hasOwn, loadStore } from "../shared/store.ts";

const inputSchema = z.object({});

export function toolMeta() {
  return {
    name: "list_tags",
    title: "List Tags",
    description:
      "List the tag vocabulary of the project together with usage statistics. " +
      "Usage counts ignore entries for files matched by .gitignore. " +
      'Returns every defined tag and every tag used by files: { name, description, defined, usageCount }. ' +
      "A tag with defined: false is used by files but was never registered (should normally not happen; register it with define_tags). " +
      "Call this before tagging a file to see which tags already exist, and before defining new tags to avoid near-duplicates.",
    tags: ["tags", "write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export function toolHandler(_args: Record<string, unknown>) {
  try {
    const root = Deno.cwd();
    const store = loadStore(root);
    const gitignore = createGitIgnore(root);
    const usage = new Map<string, number>();

    for (const [entryPath, entry] of Object.entries(store.files)) {
      if (gitignore.isIgnored(entryPath, false)) continue;
      for (const tag of entry.tags) {
        usage.set(tag, (usage.get(tag) ?? 0) + 1);
      }
    }

    const names = new Set<string>([
      ...Object.keys(store.tags),
      ...usage.keys(),
    ]);

    const tags = Array.from(names)
      .map((name) => {
        const defined = hasOwn(store.tags, name);

        return {
          name,
          description: defined ? store.tags[name]!.description : null,
          defined,
          usageCount: usage.get(name) ?? 0,
        };
      })
      .sort((a, b) => b.usageCount - a.usageCount || compareStrings(a.name, b.name));

    return {
      ok: true,
      total: tags.length,
      tags,
    };
  } catch (error) {
    return toFailure(error);
  }
}
