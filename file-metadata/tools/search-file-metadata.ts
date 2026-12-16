import { z } from "zod";
import { FILE_KINDS, LIMITS, SYMBOL_KINDS } from "../shared/constants.ts";
import { createGitIgnore } from "../shared/gitignore.ts";
import {
  normalizePathPrefix,
  toAbsoluteFromRelative,
} from "../shared/paths.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import {
  compareStrings,
  formatIssues,
  isValidTag,
  normalizeTag,
  type TStoredEntry,
} from "../shared/schemas.ts";
import { loadStore } from "../shared/store.ts";

const inputSchema = z.object({
  query: z.string().optional().describe(
    "Free-text search. Split into whitespace-separated terms; every term must appear (case- and accent-insensitive) in the file path, summary or symbol names.",
  ),
  pathPrefix: z.string().optional().describe(
    'Only include files whose project-relative path starts with this prefix, e.g. "src/auth".',
  ),
  tags: z.array(z.string()).optional().describe(
    "Tags that must be present on the file. Combined with tagMatch. Tags are normalized before matching.",
  ),
  tagMatch: z.enum(["all", "any"]).optional().describe(
    'How to combine the "tags" filter: "all" (default) requires every tag; "any" requires at least one.',
  ),
  excludeTags: z.array(z.string()).optional().describe(
    "Exclude files that have any of these tags. Takes precedence over tags.",
  ),
  kind: z.enum(FILE_KINDS).optional().describe("Only include files with this kind."),
  language: z.string().optional().describe(
    'Only include files with this derived language (case-insensitive), e.g. "typescript", "markdown".',
  ),
  symbolName: z.string().optional().describe(
    "Only include files having at least one symbol whose name contains this text (case-insensitive).",
  ),
  symbolKind: z.enum(SYMBOL_KINDS).optional().describe(
    "Only include files having at least one symbol with this kind.",
  ),
  symbolExported: z.boolean().optional().describe(
    "Only include files having at least one symbol with this exported value.",
  ),
  detail: z.enum(["compact", "full"]).optional().describe(
    'Output detail: "compact" (default) returns path, kind, summary, tags and symbol names; "full" returns the complete metadata entry for each result.',
  ),
  sort: z.enum(["path", "updatedAt"]).optional().describe(
    'Sort field: "path" (default) or "updatedAt".',
  ),
  order: z.enum(["asc", "desc"]).optional().describe(
    'Sort order: "asc" (default) or "desc". Ties are broken by path ascending.',
  ),
  limit: z.number().int().optional().describe(
    `Maximum number of results to return (1-${LIMITS.SEARCH_LIMIT_MAX}, default ${LIMITS.SEARCH_LIMIT_DEFAULT}).`,
  ),
  offset: z.number().int().optional().describe(
    "Number of matching entries to skip for pagination (default 0).",
  ),
});

function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function normalizeTagFilter(
  rawTags: string[],
  fieldName: string,
): string[] {
  const invalid: string[] = [];
  const normalized = new Set<string>();

  for (const rawTag of rawTags) {
    const tag = normalizeTag(rawTag);

    if (!isValidTag(tag)) {
      invalid.push(rawTag);
    } else {
      normalized.add(tag);
    }
  }

  if (invalid.length > 0) {
    throw new ToolError(
      "INVALID_INPUT",
      `Invalid tag(s) in "${fieldName}": ${invalid.map((tag) => `"${tag}"`).join(", ")}.`,
      {
        details: { field: fieldName, invalid },
        hint: 'Tags must match ^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$ (e.g. "auth", "domain:auth").',
      },
    );
  }

  return Array.from(normalized).sort(compareStrings);
}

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
    name: "search_file_metadata",
    title: "Search File Metadata",
    description:
      "Search tracked files by text, tag, kind, language or symbol before grepping or reading many files. " +
      "Files matched by .gitignore are ignored and excluded from results. " +
      "Filters operate on the stored metadata index (no file content is hashed); results include fileExists so you can spot missing files. " +
      'Use detail "compact" (default) to scan candidates cheaply, then call get_file_metadata on the promising paths to get full metadata and verify freshness. ' +
      "Returns total, count, offset, limit, hasMore and results.",
    tags: ["lookup"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = inputSchema.safeParse(args);

    if (!parsed.success) {
      throw new ToolError("INVALID_INPUT", "Invalid search arguments.", {
        details: { issues: formatIssues(parsed.error) },
      });
    }

    const data = parsed.data;

    const limit = data.limit ?? LIMITS.SEARCH_LIMIT_DEFAULT;

    if (limit < 1 || limit > LIMITS.SEARCH_LIMIT_MAX) {
      throw new ToolError(
        "INVALID_INPUT",
        `"limit" must be between 1 and ${LIMITS.SEARCH_LIMIT_MAX} (received ${limit}).`,
      );
    }

    const offset = data.offset ?? 0;

    if (offset < 0) {
      throw new ToolError(
        "INVALID_INPUT",
        `"offset" must be 0 or greater (received ${offset}).`,
      );
    }

    const detail = data.detail ?? "compact";
    const tagMatch = data.tagMatch ?? "all";
    const sortField = data.sort ?? "path";
    const order = data.order ?? "asc";

    const requiredTags = normalizeTagFilter(data.tags ?? [], "tags");
    const excludedTags = normalizeTagFilter(data.excludeTags ?? [], "excludeTags");
    const prefix = data.pathPrefix !== undefined
      ? normalizePathPrefix(data.pathPrefix)
      : "";
    const language = data.language?.trim().toLowerCase();
    const queryTerms = data.query
      ? normalizeSearchText(data.query).split(/\s+/).filter((term) =>
        term.length > 0
      )
      : [];
    const symbolNameNeedle = data.symbolName
      ? normalizeSearchText(data.symbolName.trim())
      : undefined;
    const hasSymbolFilter =
      symbolNameNeedle !== undefined ||
      data.symbolKind !== undefined ||
      data.symbolExported !== undefined;

    const root = Deno.cwd();
    const store = loadStore(root);
    const gitignore = createGitIgnore(root);
    const matched: Array<{ path: string; entry: TStoredEntry }> = [];

    for (const [entryPath, entry] of Object.entries(store.files)) {
      if (gitignore.isIgnored(entryPath, false)) {
        continue;
      }

      if (prefix && !entryPath.startsWith(prefix)) {
        continue;
      }

      if (data.kind !== undefined && entry.kind !== data.kind) {
        continue;
      }

      if (language && entry.language.toLowerCase() !== language) {
        continue;
      }

      if (requiredTags.length > 0) {
        const matchesTags = tagMatch === "any"
          ? requiredTags.some((tag) => entry.tags.includes(tag))
          : requiredTags.every((tag) => entry.tags.includes(tag));

        if (!matchesTags) {
          continue;
        }
      }

      if (excludedTags.some((tag) => entry.tags.includes(tag))) {
        continue;
      }

      if (hasSymbolFilter) {
        const hasMatchingSymbol = entry.symbols.some((symbol) => {
          if (
            symbolNameNeedle !== undefined &&
            !normalizeSearchText(symbol.name).includes(symbolNameNeedle)
          ) {
            return false;
          }

          if (data.symbolKind !== undefined && symbol.kind !== data.symbolKind) {
            return false;
          }

          if (
            data.symbolExported !== undefined &&
            symbol.exported !== data.symbolExported
          ) {
            return false;
          }

          return true;
        });

        if (!hasMatchingSymbol) {
          continue;
        }
      }

      if (queryTerms.length > 0) {
        const haystack = normalizeSearchText(
          `${entryPath} ${entry.summary} ${
            entry.symbols.map((symbol) => symbol.name).join(" ")
          }`,
        );

        if (!queryTerms.every((term) => haystack.includes(term))) {
          continue;
        }
      }

      matched.push({ path: entryPath, entry });
    }

    matched.sort((a, b) => {
      const primary = sortField === "updatedAt"
        ? compareStrings(a.entry.updatedAt, b.entry.updatedAt)
        : compareStrings(a.path, b.path);
      const orderedPrimary = order === "desc" ? -primary : primary;

      if (orderedPrimary !== 0) {
        return orderedPrimary;
      }

      return compareStrings(a.path, b.path);
    });

    const total = matched.length;
    const page = matched.slice(offset, offset + limit);

    const results = page.map(({ path: entryPath, entry }) => {
      const fileExists = targetExists(root, entryPath);

      if (detail === "full") {
        return {
          path: entryPath,
          metadata: entry,
          fileExists,
        };
      }

      return {
        path: entryPath,
        kind: entry.kind,
        summary: entry.summary,
        tags: entry.tags,
        symbolNames: entry.symbols
          .slice(0, LIMITS.COMPACT_SYMBOL_NAMES_MAX)
          .map((symbol) => symbol.name),
        symbolCount: entry.symbols.length,
        updatedAt: entry.updatedAt,
        fileExists,
      };
    });

    return {
      ok: true,
      total,
      count: results.length,
      offset,
      limit,
      hasMore: offset + results.length < total,
      results,
    };
  } catch (error) {
    return toFailure(error);
  }
}
