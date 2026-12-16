import { z } from "zod";
import {
  formatPointer,
  parsePath,
  type TPath,
} from "../shared/path.ts";
import { stopParsing, type TContainerKind, type TScalarKind } from "../shared/parser.ts";
import {
  compileKeyPattern,
  compileWhere,
  decodeCursor,
  encodeCursor,
  keyMatches,
  matchContainer,
  matchScalar,
  previewContainer,
  previewScalar,
  type IPreview,
} from "../shared/query.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { loadSource, parseSourceStream, sourceSummary } from "../shared/source.ts";
import { parseArgs } from "../shared/tooling.ts";
import { type JValue } from "../shared/model.ts";

const inputSchema = z.object({
  data: z.unknown().optional().describe(
    "Inline JSON value to inspect. Provide data or file, not both.",
  ),
  file: z.string().optional().describe(
    "Path to a JSON file, relative to the project root. Provide data or file, not both.",
  ),
  path: z.unknown().optional().describe(
    'Location of the object to inspect. Defaults to the root. Accepts dotted shorthand ("users.0"), a JSON Pointer ("/users/0"), or an array of segments.',
  ),
  keyPattern: z.string().optional().describe(
    "Regular expression matched against each property name (JavaScript regex syntax, without slashes).",
  ),
  where: z.unknown().optional().describe(
    'Predicate over each child value. Fields: type, equals, contains, regex, gt, gte, lt, lte, empty, caseSensitive. All given fields must match (AND). Containers only match type. Example: {"type":"number","gte":18}.',
  ),
  caseSensitive: z.boolean().optional().describe(
    "Case sensitivity for keyPattern and for where string comparisons unless where.caseSensitive overrides it. Default true.",
  ),
  limit: z.number().int().min(1).max(1000).optional().describe(
    "Maximum number of properties to return per page. Default 100.",
  ),
  cursor: z.string().optional().describe(
    "Opaque nextCursor returned by a previous json_keys call, to continue with the next page.",
  ),
  maxStringLength: z.number().int().min(1).max(20000).optional().describe(
    "Maximum characters included for string previews. Default 200.",
  ),
});

interface IKeyEntry extends IPreview {
  key: string;
  path: string;
}

export function toolMeta() {
  return {
    name: "json_keys",
    title: "List or Filter Object Keys",
    description:
      "List the keys of the JSON object at a path, with a bounded preview of each child value. " +
      "Optionally filter by keyPattern (property name regex) and/or where (predicate over the child value, e.g. filter keys whose value is a number >= 18). " +
      "Only the target object is traversed; the entry gives a key, its canonical JSON Pointer path, type and value preview. " +
      "Results are paginated with limit + nextCursor. To search the whole document recursively, use json_find. " +
      "Accepts inline data or a JSON file; files are parsed with bounded memory.",
    tags: ["read"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const source = loadSource(parsed as Record<string, unknown>);
    const target: TPath = parsePath(parsed.path ?? "", "path");
    const targetPointer = formatPointer(target);
    const caseSensitive = parsed.caseSensitive ?? true;
    const keyPattern = compileKeyPattern(parsed.keyPattern, caseSensitive);
    const where = compileWhere(parsed.where, caseSensitive);
    const limit = parsed.limit ?? 100;
    const maxStringLength = parsed.maxStringLength ?? 200;
    const skipTotal = decodeCursor(parsed.cursor);
    let skipped = skipTotal;

    let foundTarget = false;
    let targetKind: TContainerKind | null = null;
    let activeDepth: number | null = null;
    const entries: IKeyEntry[] = [];
    let hasMore = false;

    const handleKey = (path: readonly (string | number)[], preview: IPreview) => {
      if (!keyMatches(path, keyPattern, undefined, caseSensitive)) return;
      if (skipped > 0) {
        skipped--;
        return;
      }
      if (entries.length >= limit) {
        hasMore = true;
        stopParsing();
      }
      entries.push({
        key: String(path[path.length - 1]),
        path: formatPointer(path),
        ...preview,
      });
    };

    const visitor = {
      onContainerStart(
        path: readonly (string | number)[],
        kind: TContainerKind,
        _start: unknown,
        depth: number,
      ) {
        if (!foundTarget) {
          if (formatPointer(path) === targetPointer) {
            foundTarget = true;
            targetKind = kind;
            if (kind !== "object") {
              throw new ToolError(
                "TYPE_MISMATCH",
                `The value at "${targetPointer || "/"}" is ${kind === "array" ? "an array" : "an object"}; json_keys requires an object. Use json_read to browse arrays.`,
                { details: { actualType: kind, path: targetPointer } },
              );
            }
            activeDepth = depth;
          }
          return;
        }
        if (activeDepth !== null && depth === activeDepth + 1) {
          // With no value predicate, every key matches regardless of value type.
          if (where !== null && !matchContainer(where, kind)) return;
          handleKey(path, previewContainer(kind));
        }
      },
      onScalar(
        path: readonly (string | number)[],
        kind: TScalarKind,
        value: JValue,
        _range: unknown,
        depth: number,
      ) {
        if (!foundTarget) {
          if (formatPointer(path) === targetPointer) {
            throw new ToolError(
              "TYPE_MISMATCH",
              `The value at "${targetPointer || "/"}" is a ${kind}, not an object; json_keys requires an object.`,
              { details: { actualType: kind, path: targetPointer } },
            );
          }
          return;
        }
        if (activeDepth !== null && depth === activeDepth + 1) {
          if (!matchScalar(where, kind, value)) return;
          handleKey(path, previewScalar(kind, value, maxStringLength));
        }
      },
      onContainerEnd(
        path: readonly (string | number)[],
        _kind: TContainerKind,
        _range: unknown,
        _childCount: number,
        _lastChildEnd: number | null,
        depth: number,
      ) {
        if (foundTarget && activeDepth !== null && depth === activeDepth) {
          stopParsing();
        }
      },
    };

    parseSourceStream(source, visitor);

    if (!foundTarget) {
      throw new ToolError(
        "PATH_NOT_FOUND",
        `No value exists at path "${targetPointer || "/"}".`,
        { hint: "Use json_read on a parent path or json_find to locate the correct path." },
      );
    }
    if (targetKind !== "object") {
      throw new ToolError(
        "TYPE_MISMATCH",
        `The value at "${targetPointer || "/"}" is not an object.`,
      );
    }

    return {
      ok: true,
      source: sourceSummary(source),
      path: targetPointer,
      count: entries.length,
      keys: entries,
      ...(hasMore ? { nextCursor: encodeCursor(skipTotal + entries.length) } : {}),
    };
  } catch (error) {
    return toFailure(error);
  }
}
