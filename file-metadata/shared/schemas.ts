import { z } from "zod";
import {
  FILE_KINDS,
  LIMITS,
  SCHEMA_VERSION,
  SYMBOL_KINDS,
  SYMBOL_NAME_REGEX,
  TAG_REGEX,
} from "./constants.ts";
import { ToolError } from "./result.ts";

export const fileKindSchema = z.enum(FILE_KINDS);
export const symbolKindSchema = z.enum(SYMBOL_KINDS);

export const symbolSchema = z.object({
  name: z.string(),
  kind: symbolKindSchema,
  exported: z.boolean(),
});

export const writableMetadataSchema = z.object({
  kind: fileKindSchema,
  summary: z.string(),
  symbols: z.array(symbolSchema),
  tags: z.array(z.string()),
});

export const tagDefinitionSchema = z.object({
  description: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const storedEntrySchema = z.object({
  kind: fileKindSchema,
  summary: z.string(),
  symbols: z.array(symbolSchema),
  tags: z.array(z.string()),
  language: z.string(),
  contentHash: z.string(),
  size: z.number().int().nonnegative(),
  lines: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const storeSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  updatedAt: z.string(),
  tags: z.record(z.string(), tagDefinitionSchema),
  files: z.record(z.string(), storedEntrySchema),
});

export type TFileKind = (typeof FILE_KINDS)[number];
export type TSymbolKind = (typeof SYMBOL_KINDS)[number];
export type TSymbol = z.infer<typeof symbolSchema>;
export type TWritableMetadata = z.infer<typeof writableMetadataSchema>;
export type TTagDefinition = z.infer<typeof tagDefinitionSchema>;
export type TStoredEntry = z.infer<typeof storedEntrySchema>;
export type TStoreData = z.infer<typeof storeSchema>;

export interface IIssue {
  field: string;
  message: string;
}

export function formatIssues(error: z.ZodError): IIssue[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join(".") : "(root)",
    message: issue.message,
  }));
}

export function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1;
  }

  if (a > b) {
    return 1;
  }

  return 0;
}

export function compareSymbols(a: TSymbol, b: TSymbol): number {
  return compareStrings(a.name, b.name) || compareStrings(a.kind, b.kind);
}

export function normalizeWhitespace(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/**
 * Normalizes a tag: trim, lowercase, remove spaces around ":", spaces/underscores to "-",
 * collapse repeated hyphens.
 */
export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s*:\s*/g, ":")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-");
}

export function isValidTag(tag: string): boolean {
  return (
    tag.length > 0 &&
    tag.length <= LIMITS.TAG_MAX_LENGTH &&
    TAG_REGEX.test(tag)
  );
}

/**
 * Validates and canonicalizes the writable metadata fields for a file.
 * Throws ToolError(INVALID_METADATA) with per-field issues when invalid.
 */
export function parseWritableMetadata(
  input: Record<string, unknown>,
): TWritableMetadata {
  const candidate = {
    kind: input.kind,
    summary: input.summary,
    symbols: input.symbols,
    tags: input.tags,
  };

  const parsed = writableMetadataSchema.safeParse(candidate);

  if (!parsed.success) {
    throw new ToolError(
      "INVALID_METADATA",
      "Metadata does not match the required schema.",
      {
        details: { issues: formatIssues(parsed.error) },
        hint: "Read the metadata_structure resource for the exact schema. Required fields: kind, summary, symbols and tags.",
      },
    );
  }

  const issues: IIssue[] = [];

  const summary = normalizeWhitespace(parsed.data.summary);

  if (summary.length === 0) {
    issues.push({
      field: "summary",
      message: "Summary must not be empty (after trimming whitespace).",
    });
  } else if (summary.length > LIMITS.SUMMARY_MAX_LENGTH) {
    issues.push({
      field: "summary",
      message: `Summary is ${summary.length} characters after whitespace normalization; maximum is ${LIMITS.SUMMARY_MAX_LENGTH}.`,
    });
  }

  if (parsed.data.symbols.length > LIMITS.SYMBOLS_MAX_COUNT) {
    issues.push({
      field: "symbols",
      message: `Too many symbols (${parsed.data.symbols.length}); maximum is ${LIMITS.SYMBOLS_MAX_COUNT}.`,
    });
  }

  const seenSymbols = new Map<string, number>();

  const symbols: TSymbol[] = parsed.data.symbols.map((symbol, index) => {
    const name = symbol.name.trim();

    if (name.length === 0) {
      issues.push({
        field: `symbols.${index}.name`,
        message: "Symbol name must not be empty.",
      });
    } else if (name.length > LIMITS.SYMBOL_NAME_MAX_LENGTH) {
      issues.push({
        field: `symbols.${index}.name`,
        message: `Symbol name is ${name.length} characters; maximum is ${LIMITS.SYMBOL_NAME_MAX_LENGTH}.`,
      });
    } else if (!SYMBOL_NAME_REGEX.test(name)) {
      issues.push({
        field: `symbols.${index}.name`,
        message: `Invalid symbol name "${name}". Use an identifier-like name, optionally dotted (e.g. "verifyToken" or "TokenService.verify"); no spaces, generics or punctuation other than "_", "$" and ".".`,
      });
    }

    const dedupeKey = `${name}\u0000${symbol.kind}`;

    if (seenSymbols.has(dedupeKey)) {
      issues.push({
        field: `symbols.${index}.name`,
        message: `Duplicate symbol "${name}" with kind "${symbol.kind}" (already declared at symbols.${seenSymbols.get(dedupeKey)}).`,
      });
    } else {
      seenSymbols.set(dedupeKey, index);
    }

    return {
      name,
      kind: symbol.kind,
      exported: symbol.exported,
    };
  });

  const normalizedTags = new Set<string>();

  parsed.data.tags.forEach((rawTag, index) => {
    const tag = normalizeTag(rawTag);

    if (!isValidTag(tag)) {
      issues.push({
        field: `tags.${index}`,
        message: `Invalid tag "${rawTag}". Tags must be lowercase, at most ${LIMITS.TAG_MAX_LENGTH} characters and match ^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$ (e.g. "auth", "domain:auth").`,
      });
    } else {
      normalizedTags.add(tag);
    }
  });

  const tags = Array.from(normalizedTags).sort(compareStrings);

  if (tags.length > LIMITS.TAGS_MAX_PER_FILE) {
    issues.push({
      field: "tags",
      message: `Too many tags (${tags.length}); maximum is ${LIMITS.TAGS_MAX_PER_FILE} per file.`,
    });
  }

  if (issues.length > 0) {
    throw new ToolError(
      "INVALID_METADATA",
      `Metadata validation failed with ${issues.length} issue(s).`,
      {
        details: { issues },
        hint: "Fix the reported fields and call save_file_metadata again. Read the metadata_structure resource for constraints.",
      },
    );
  }

  return {
    kind: parsed.data.kind,
    summary,
    symbols: symbols.slice().sort(compareSymbols),
    tags,
  };
}
