import { z } from "zod";
import { type JValue } from "../shared/model.ts";
import { formatPointer, parsePath, type TPath } from "../shared/path.ts";
import {
  type INodeRange,
  type INodeStart,
  stopParsing,
  type TContainerKind,
  type TScalarKind,
} from "../shared/parser.ts";
import {
  compileKeyPattern,
  compileWhere,
  decodeCursor,
  encodeCursor,
  type IPreview,
  keyMatches,
  matchContainer,
  matchScalar,
  previewContainer,
  previewScalar,
} from "../shared/query.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { loadSource, parseSourceStream, sourceSummary } from "../shared/source.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  data: z.unknown().optional().describe(
    "Inline JSON value to search. Provide data or file, not both.",
  ),
  file: z.string().optional().describe(
    "Path to a JSON file, relative to the project root. Provide data or file, not both.",
  ),
  path: z.unknown().optional().describe(
    'Scope to search within (the scope value and all its descendants). Defaults to the root. Dotted shorthand, JSON Pointer, or array of segments.',
  ),
  key: z.string().optional().describe(
    "Exact object property name to match. Only object members have a key; root values and array elements are skipped when a key filter is present.",
  ),
  keyPattern: z.string().optional().describe(
    "Regular expression matched against object property names (JavaScript regex syntax, without slashes).",
  ),
  where: z.unknown().optional().describe(
    'Predicate over values. Fields: type, equals, contains, regex, gt, gte, lt, lte, empty, caseSensitive. Containers only match type. Examples: {"equals":"admin"}, {"type":"number","gt":100}, {"type":"object"}.',
  ),
  caseSensitive: z.boolean().optional().describe(
    "Case sensitivity for key, keyPattern and string predicates unless where.caseSensitive overrides it. Default true.",
  ),
  mode: z.enum(["first", "last", "all", "count"]).optional().describe(
    'first (default) stops at the first match in document order; last scans the whole scope and keeps only the final match; all returns a paginated list; count returns only the number of matches.',
  ),
  maxDepth: z.number().int().min(0).max(512).optional().describe(
    "Maximum depth relative to the scope path (the scope itself is depth 0). Omit for unlimited depth.",
  ),
  limit: z.number().int().min(1).max(500).optional().describe(
    "Maximum matches per page in mode=all. Default 50.",
  ),
  cursor: z.string().optional().describe(
    "Opaque nextCursor returned by a previous mode=all call, to continue with the next page.",
  ),
  maxStringLength: z.number().int().min(1).max(20000).optional().describe(
    "Maximum characters included for string previews. Default 200.",
  ),
});

interface IMatch extends IPreview {
  path: string;
  key?: string;
}

function isWithinScope(candidatePointer: string, scopePointer: string): boolean {
  if (scopePointer === "") return true;
  return candidatePointer === scopePointer ||
    candidatePointer.startsWith(`${scopePointer}/`);
}

export function toolMeta() {
  return {
    name: "json_find",
    title: "Find Keys or Values",
    description:
      "Search a JSON document (or the subtree under path) for object keys and/or values without loading it into memory. " +
      "Combine key (exact property name), keyPattern (property-name regex) and where (value predicate: equals, type, contains, regex, numeric/string bounds). All given filters must match. " +
      "Modes: first returns the first match and stops early; last returns only the final match after scanning the scope; all returns paginated matches; count returns the number of matches. " +
      "Every match includes its canonical JSON Pointer path, optional object key, type and bounded preview. " +
      "This single tool answers 'filter key paths by value', 'find key by value', 'find last key by value' and 'get key path by value'. " +
      "For direct children of one object with value filters, json_keys is cheaper. Accepts inline data or a JSON file.",
    tags: ["read"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const source = loadSource(parsed as Record<string, unknown>);
    const scope: TPath = parsePath(parsed.path ?? "", "path");
    const scopePointer = formatPointer(scope);
    const caseSensitive = parsed.caseSensitive ?? true;
    const keyPattern = compileKeyPattern(parsed.keyPattern, caseSensitive);
    const where = compileWhere(parsed.where, caseSensitive);
    const exactKey = parsed.key;

    if (exactKey === undefined && keyPattern === null && where === null) {
      throw new ToolError(
        "INVALID_INPUT",
        "At least one filter is required: key (exact property name), keyPattern (regex), or where (value predicate).",
      );
    }

    const mode = parsed.mode ?? "first";
    const limit = parsed.limit ?? 50;
    const maxStringLength = parsed.maxStringLength ?? 200;
    const maxDepth = parsed.maxDepth;
    const skipTotal = decodeCursor(parsed.cursor);
    let skipped = skipTotal;

    let singleMatch: IMatch | null = null;
    let matchCount = 0;
    let hasMore = false;
    const matches: IMatch[] = [];

    const baseFor = (path: readonly (string | number)[], preview: IPreview): IMatch => {
      const last = path[path.length - 1];
      return {
        path: formatPointer(path),
        ...(typeof last === "string" ? { key: last } : {}),
        ...preview,
      };
    };

    const emit = (match: IMatch) => {
      if (mode === "count") {
        matchCount++;
        return;
      }
      if (mode === "first") {
        singleMatch = match;
        stopParsing();
      }
      if (mode === "last") {
        singleMatch = match;
        return;
      }
      if (skipped > 0) {
        skipped--;
        return;
      }
      if (matches.length >= limit) {
        hasMore = true;
        stopParsing();
      }
      matches.push(match);
    };

    const candidateAllowed = (
      path: readonly (string | number)[],
      pointer: string,
      depth: number,
    ): boolean => {
      if (!isWithinScope(pointer, scopePointer)) return false;
      const relativeDepth = depth - scope.length;
      if (relativeDepth < 0) return false;
      if (maxDepth !== undefined && relativeDepth > maxDepth) return false;
      if ((exactKey !== undefined || keyPattern !== null) && !keyMatches(path, keyPattern, exactKey, caseSensitive)) {
        return false;
      }
      return true;
    };

    const visitor = {
      onContainerStart(
        path: readonly (string | number)[],
        kind: TContainerKind,
        _start: INodeStart,
        depth: number,
      ) {
        const pointer = formatPointer(path);
        if (!candidateAllowed(path, pointer, depth)) return;
        // With no value predicate, a key-only search matches containers too.
        if (where !== null && !matchContainer(where, kind)) return;
        emit(baseFor(path, previewContainer(kind)));
      },
      onScalar(
        path: readonly (string | number)[],
        kind: TScalarKind,
        value: JValue,
        _range: INodeRange,
        depth: number,
      ) {
        const pointer = formatPointer(path);
        if (!candidateAllowed(path, pointer, depth)) return;
        if (!matchScalar(where, kind, value)) return;
        emit(baseFor(path, previewScalar(kind, value, maxStringLength)));
      },
    };

    parseSourceStream(source, visitor);

    const common = {
      ok: true,
      source: sourceSummary(source),
      path: scopePointer,
      mode,
    };

    if (mode === "count") {
      return { ...common, count: matchCount };
    }
    if (mode === "first" || mode === "last") {
      return { ...common, found: singleMatch !== null, match: singleMatch };
    }
    return {
      ...common,
      returned: matches.length,
      matches,
      ...(hasMore ? { nextCursor: encodeCursor(skipTotal + matches.length) } : {}),
    };
  } catch (error) {
    return toFailure(error);
  }
}
