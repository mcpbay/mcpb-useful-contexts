import { z } from "zod";
import {
  type JValue,
  toOutput,
  type TOutputValue,
} from "../shared/model.ts";
import {
  formatPointer,
  parsePath,
  type TPath,
} from "../shared/path.ts";
import {
  type INodeRange,
  type INodeStart,
  stopParsing,
  type TContainerKind,
  type TScalarKind,
} from "../shared/parser.ts";
import {
  decodeCursor,
  encodeCursor,
  type IPreview,
  previewContainer,
  previewScalar,
} from "../shared/query.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { loadSource, parseSourceStream, sourceSummary } from "../shared/source.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  data: z.unknown().optional().describe(
    "Inline JSON value to read. Provide data or file, not both.",
  ),
  file: z.string().optional().describe(
    "Path to a JSON file, relative to the project root. Provide data or file, not both.",
  ),
  path: z.unknown().optional().describe(
    'Location to read. Defaults to the root. Accepts dotted shorthand ("users.1.name"), a JSON Pointer ("/users/1/name"), or an array of segments.',
  ),
  view: z.enum(["summary", "full"]).optional().describe(
    'How much of a container to return. "summary" (default) returns paginated direct children with previews. "full" returns the complete value if its JSON source size is at most maxBytes; otherwise OUTPUT_TOO_LARGE. Scalars are returned directly in either view.',
  ),
  limit: z.number().int().min(1).max(1000).optional().describe(
    "Maximum number of direct children to include in a summary page. Default 50.",
  ),
  cursor: z.string().optional().describe(
    "Opaque nextCursor returned by a previous summary call, to continue with the next page.",
  ),
  maxBytes: z.number().int().min(1).max(64 * 1024 * 1024).optional().describe(
    'Maximum source bytes accepted for view="full". Default 262144 (256 KiB).',
  ),
  maxStringLength: z.number().int().min(1).max(10_000_000).optional().describe(
    "Maximum characters in string previews. Default 200 in summary mode. In full mode strings are complete unless this is set.",
  ),
});

interface IReadEntry extends IPreview {
  path: string;
  key?: string;
  index?: number;
}

type TReadValue = TOutputValue;

function readSummary(
  source: ReturnType<typeof loadSource>,
  target: TPath,
  targetPointer: string,
  limit: number,
  skipTotal: number,
  maxStringLength: number,
): Record<string, unknown> {
  let foundTarget = false;
  let targetKind: TContainerKind | null = null;
  let activeDepth: number | null = null;
  let scalarPreview: IPreview | null = null;
  let skipped = skipTotal;
  let total = 0;
  const entries: IReadEntry[] = [];

  const addEntry = (path: readonly (string | number)[], preview: IPreview) => {
    if (skipped > 0) {
      skipped--;
      return;
    }
    if (entries.length >= limit) return;
    const last = path[path.length - 1];
    const entry: IReadEntry = { path: formatPointer(path), ...preview };
    if (typeof last === "string") entry.key = last;
    else entry.index = Number(last);
    entries.push(entry);
  };

  const visitor = {
    onContainerStart(
      path: readonly (string | number)[],
      kind: TContainerKind,
      _start: INodeStart,
      depth: number,
    ) {
      if (!foundTarget) {
        if (formatPointer(path) === targetPointer) {
          foundTarget = true;
          targetKind = kind;
          activeDepth = depth;
        }
        return;
      }
      if (activeDepth !== null && depth === activeDepth + 1) {
        addEntry(path, previewContainer(kind));
      }
    },
    onScalar(
      path: readonly (string | number)[],
      kind: TScalarKind,
      value: JValue,
      _range: INodeRange,
      depth: number,
    ) {
      if (!foundTarget) {
        if (formatPointer(path) === targetPointer) {
          foundTarget = true;
          scalarPreview = previewScalar(kind, value, maxStringLength);
          stopParsing();
        }
        return;
      }
      if (activeDepth !== null && depth === activeDepth + 1) {
        addEntry(path, previewScalar(kind, value, maxStringLength));
      }
    },
    onContainerEnd(
      path: readonly (string | number)[],
      _kind: TContainerKind,
      _range: INodeRange,
      childCount: number,
      _lastChildEnd: number | null,
      depth: number,
    ) {
      if (foundTarget && activeDepth !== null && depth === activeDepth) {
        total = childCount;
        stopParsing();
      }
    },
  };

  parseSourceStream(source, visitor);

  if (!foundTarget) {
    throw new ToolError(
      "PATH_NOT_FOUND",
      `No value exists at path "${targetPointer || "/"}".`,
      { hint: "Use json_keys on a parent object to inspect available keys, or json_find to search by value." },
    );
  }

  const landedScalar = scalarPreview as IPreview | null;
  if (landedScalar !== null) {
    return {
      ok: true,
      source: sourceSummary(source),
      path: targetPointer,
      view: "scalar",
      ...landedScalar,
    };
  }

  const hasMore = skipTotal + entries.length < total;
  return {
    ok: true,
    source: sourceSummary(source),
    path: targetPointer,
    view: "summary",
    type: targetKind,
    total,
    returned: entries.length,
    entries,
    ...(hasMore ? { nextCursor: encodeCursor(skipTotal + entries.length) } : {}),
  };
}

function readFull(
  source: ReturnType<typeof loadSource>,
  target: TPath,
  targetPointer: string,
  maxBytes: number,
  maxStringLength: number,
): Record<string, unknown> {
  let foundTarget = false;
  let inTarget = false;
  let targetDepth: number | null = null;
  let targetType: string | null = null;
  let targetStart = 0;
  let scalarPreview: IPreview | null = null;
  let hasFullRoot = false;
  let fullRoot: JValue | undefined;
  let fullBytes = 0;
  const stack: (JValue[] | Map<string, JValue>)[] = [];

  const tooLarge = (bytes: number): never => {
    throw new ToolError(
      "OUTPUT_TOO_LARGE",
      `The value at "${targetPointer || "/"}" exceeds maxBytes (${maxBytes} bytes) and cannot be returned with view="full".`,
      {
        details: { bytes, maxBytes, path: targetPointer },
        hint: "Use the default summary view with limit/nextCursor to browse children, read a deeper path, or narrow the value with json_find.",
      },
    );
  };

  const attach = (path: readonly (string | number)[], value: JValue) => {
    if (stack.length === 0) {
      fullRoot = value;
      hasFullRoot = true;
      return;
    }
    const parent = stack[stack.length - 1]!;
    if (Array.isArray(parent)) {
      parent.push(value);
    } else {
      parent.set(String(path[path.length - 1]), value);
    }
  };

  const visitor = {
    onContainerStart(
      path: readonly (string | number)[],
      kind: TContainerKind,
      start: INodeStart,
      depth: number,
    ) {
      if (!foundTarget) {
        if (formatPointer(path) === targetPointer) {
          foundTarget = true;
          targetType = kind;
          targetDepth = depth;
          targetStart = start.valueStart;
          inTarget = true;
          const container: JValue[] | Map<string, JValue> = kind === "object"
            ? new Map()
            : [];
          attach(path, container);
          stack.push(container);
        }
        return;
      }
      if (!inTarget) return;
      if (start.valueStart - targetStart > maxBytes) {
        tooLarge(start.valueStart - targetStart);
      }
      const container: JValue[] | Map<string, JValue> = kind === "object"
        ? new Map()
        : [];
      attach(path, container);
      stack.push(container);
    },
    onScalar(
      path: readonly (string | number)[],
      kind: TScalarKind,
      value: JValue,
      range: INodeRange,
      _depth: number,
    ) {
      if (!foundTarget) {
        if (formatPointer(path) === targetPointer) {
          const bytes = range.end - range.valueStart;
          if (bytes > maxBytes) tooLarge(bytes);
          foundTarget = true;
          targetType = kind;
          foundTarget = true;
          scalarPreview = previewScalar(kind, value, maxStringLength);
          stopParsing();
        }
        return;
      }
      if (!inTarget) return;
      if (range.end - targetStart > maxBytes) tooLarge(range.end - targetStart);
      attach(path, value);
    },
    onContainerEnd(
      path: readonly (string | number)[],
      _kind: TContainerKind,
      range: INodeRange,
      _childCount: number,
      _lastChildEnd: number | null,
      depth: number,
    ) {
      if (!inTarget) return;
      stack.pop();
      if (foundTarget && targetDepth !== null && depth === targetDepth && formatPointer(path) === targetPointer) {
        if (range.end - range.valueStart > maxBytes) {
          tooLarge(range.end - range.valueStart);
        }
        fullBytes = range.end - range.valueStart;
        inTarget = false;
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

  const landedScalar = scalarPreview as IPreview | null;
  if (landedScalar !== null) {
    return {
      ok: true,
      source: sourceSummary(source),
      path: targetPointer,
      view: "full",
      ...landedScalar,
    };
  }

  if (!hasFullRoot) {
    throw new ToolError("INTERNAL_ERROR", "The target value could not be materialized.");
  }

  return {
    ok: true,
    source: sourceSummary(source),
    path: targetPointer,
    view: "full",
    type: targetType,
    value: toOutput(fullRoot as JValue) as TReadValue,
    bytes: fullBytes,
  };
}

export function toolMeta() {
  return {
    name: "json_read",
    title: "Read JSON by Path",
    description:
      "Read the JSON value at a path (for example foo.bar.1.zoo or /foo/bar/1/zoo). " +
      'Scalars are returned directly with bounded string previews. Containers default to view="summary": paginated direct children with key/index, canonical path, type and preview (safe for huge arrays/objects). ' +
      'Use view="full" to get a complete container or string, guarded by maxBytes (default 256 KiB); larger values return OUTPUT_TOO_LARGE instead of flooding the response. ' +
      "Accepts inline data or a JSON file; file reads use bounded memory and stop as soon as the target is resolved.",
    tags: ["read"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const source = loadSource(parsed as Record<string, unknown>);
    const target = parsePath(parsed.path ?? "", "path");
    const targetPointer = formatPointer(target);
    const view = parsed.view ?? "summary";

    if (view === "full") {
      return readFull(
        source,
        target,
        targetPointer,
        parsed.maxBytes ?? 262144,
        parsed.maxStringLength ?? Number.MAX_SAFE_INTEGER,
      );
    }

    return readSummary(
      source,
      target,
      targetPointer,
      parsed.limit ?? 50,
      decodeCursor(parsed.cursor),
      parsed.maxStringLength ?? 200,
    );
  } catch (error) {
    return toFailure(error);
  }
}
