import { z } from "zod";
import {
  LIMITS,
} from "../shared/constants.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import {
  compareStrings,
  formatIssues,
  type IIssue,
  isValidTag,
  normalizeTag,
  normalizeWhitespace,
} from "../shared/schemas.ts";
import { hasOwn, mutateStore } from "../shared/store.ts";

const inputSchema = z.object({
  tags: z.array(
    z.object({
      name: z.string().describe(
        'Tag name. Lowercase; namespaced tags use a single colon (e.g. "auth", "domain:auth", "layer:ui").',
      ),
      description: z.string().describe(
        `Short description of what the tag means (1-${LIMITS.TAG_DESCRIPTION_MAX_LENGTH} characters).`,
      ),
    }),
  ).describe(
    `Tag definitions to create or update (1-${LIMITS.DEFINE_TAGS_MAX_COUNT} per call). Existing tags with a different description are updated.`,
  ),
});

export function toolMeta() {
  return {
    name: "define_tags",
    title: "Define Tags",
    description:
      "Create or update tag definitions in the controlled tag vocabulary. " +
      "save_file_metadata rejects any tag that has not been defined here (error UNDEFINED_TAGS), so call define_tags before tagging a file with a new tag. " +
      "Each definition needs a name and a short description. " +
      "Passing an existing tag with the same description is a no-op; with a different description it updates the description. " +
      "Returns created, updated and unchanged tag names.",
    tags: ["tags", "write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = inputSchema.safeParse(args);

    if (!parsed.success) {
      throw new ToolError("INVALID_INPUT", "Invalid tag definitions.", {
        details: { issues: formatIssues(parsed.error) },
      });
    }

    if (
      parsed.data.tags.length < 1 ||
      parsed.data.tags.length > LIMITS.DEFINE_TAGS_MAX_COUNT
    ) {
      throw new ToolError(
        "INVALID_INPUT",
        `Provide between 1 and ${LIMITS.DEFINE_TAGS_MAX_COUNT} tag definitions per call (received ${parsed.data.tags.length}).`,
      );
    }

    const issues: IIssue[] = [];
    const normalized: Array<{ name: string; description: string }> = [];
    const seen = new Map<string, number>();

    parsed.data.tags.forEach((item, index) => {
      const name = normalizeTag(item.name);
      const description = normalizeWhitespace(item.description);

      if (!isValidTag(name)) {
        issues.push({
          field: `tags.${index}.name`,
          message: `Invalid tag "${item.name}". Tags must be lowercase, at most ${LIMITS.TAG_MAX_LENGTH} characters and match ^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$ (e.g. "auth", "domain:auth").`,
        });
      }

      if (description.length === 0) {
        issues.push({
          field: `tags.${index}.description`,
          message: "Tag description must not be empty.",
        });
      } else if (description.length > LIMITS.TAG_DESCRIPTION_MAX_LENGTH) {
        issues.push({
          field: `tags.${index}.description`,
          message: `Tag description is ${description.length} characters; maximum is ${LIMITS.TAG_DESCRIPTION_MAX_LENGTH}.`,
        });
      }

      if (isValidTag(name)) {
        if (seen.has(name)) {
          issues.push({
            field: `tags.${index}.name`,
            message: `Duplicate tag "${name}" in the same request (already declared at tags.${seen.get(name)}).`,
          });
        } else {
          seen.set(name, index);
        }
      }

      normalized.push({ name, description });
    });

    if (issues.length > 0) {
      throw new ToolError(
        "INVALID_INPUT",
        `Tag definitions validation failed with ${issues.length} issue(s).`,
        {
          details: { issues },
          hint: "Fix the reported tag definitions and call define_tags again. See the tag_system resource.",
        },
      );
    }

    const result = await mutateStore(Deno.cwd(), (store) => {
      const created: string[] = [];
      const updated: string[] = [];
      const unchanged: string[] = [];
      const now = new Date().toISOString();

      for (const { name, description } of normalized) {
        if (!hasOwn(store.tags, name)) {
          store.tags[name] = {
            description,
            createdAt: now,
            updatedAt: now,
          };
          created.push(name);
          continue;
        }

        const existing = store.tags[name]!;

        if (existing.description !== description) {
          store.tags[name] = {
            description,
            createdAt: existing.createdAt,
            updatedAt: now,
          };
          updated.push(name);
        } else {
          unchanged.push(name);
        }
      }

      return {
        changed: created.length > 0 || updated.length > 0,
        value: {
          ok: true as const,
          created: created.sort(compareStrings),
          updated: updated.sort(compareStrings),
          unchanged: unchanged.sort(compareStrings),
        },
      };
    });

    return result;
  } catch (error) {
    return toFailure(error);
  }
}
