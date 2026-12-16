import {
  type IResolvedFile,
  resolveExistingFile,
} from "./files.ts";
import { type JValue, fromJs, serializeValue } from "./model.ts";
import {
  type IJsonVisitor,
  type IParseOptions,
  type IParseResult,
  JsonSyntaxError,
  parseFile,
  parseJsonBytes,
  parseJsonTextToValue,
} from "./parser.ts";
import { ToolError } from "./result.ts";

export type TLoadedSource =
  | { kind: "inline"; value: JValue }
  | { kind: "file"; file: IResolvedFile; size: number };

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * Reads the common `data` / `file` source arguments.
 * Exactly one is required; `data` may be any JSON value including null.
 */
export function loadSource(
  args: Record<string, unknown>,
  rootDir: string = Deno.cwd(),
): TLoadedSource {
  const hasData = hasOwn(args, "data") && args.data !== undefined;
  const hasFile = hasOwn(args, "file") && args.file !== undefined;
  if (hasData && hasFile) {
    throw new ToolError(
      "INVALID_INPUT",
      "Provide either data (inline JSON) or file (a path to a JSON file), not both.",
    );
  }
  if (!hasData && !hasFile) {
    throw new ToolError(
      "INVALID_INPUT",
      "A source is required: provide data for inline JSON or file for a JSON file path.",
    );
  }
  if (hasData) {
    return { kind: "inline", value: fromJs(args.data) };
  }

  const file = resolveExistingFile(args.file, rootDir);
  let size = 0;
  try {
    size = Deno.statSync(file.absolutePath).size;
  } catch (error) {
    throw new ToolError(
      "FILE_IO_ERROR",
      `Could not stat "${file.relativePath}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { kind: "file", file, size };
}

/** Parses a JSON string argument, reporting syntax errors as INVALID_INPUT. */
export function parseJsonTextArgument(text: unknown, label: string): JValue {
  if (typeof text !== "string") {
    throw new ToolError("INVALID_INPUT", `${label} must be a string containing JSON text.`);
  }
  try {
    return parseJsonTextToValue(text);
  } catch (error) {
    if (error instanceof JsonSyntaxError) {
      throw new ToolError(
        "INVALID_INPUT",
        `${label} is not valid JSON: ${error.message}`,
        {
          details: {
            syntaxCode: error.code,
            line: error.line,
            column: error.column,
            offset: error.offset,
          },
        },
      );
    }
    throw error;
  }
}

/**
 * Reads a value from `value` (normal tool argument) or `valueJson` (exact JSON
 * text, used to preserve large numbers and exact literals).
 */
export function readValueArgument(
  object: Record<string, unknown>,
  label = "value",
  required = true,
): JValue | undefined {
  const hasValue = hasOwn(object, "value") && object.value !== undefined;
  const hasValueJson = hasOwn(object, "valueJson") && object.valueJson !== undefined;
  if (hasValue && hasValueJson) {
    throw new ToolError(
      "INVALID_INPUT",
      `Provide either ${label} or ${label}Json, not both.`,
    );
  }
  if (hasValueJson) {
    return parseJsonTextArgument(object.valueJson, `${label}Json`);
  }
  if (hasValue) return fromJs(object.value);
  if (required) {
    throw new ToolError(
      "INVALID_INPUT",
      `Missing ${label}. Provide ${label} (any JSON value) or ${label}Json (exact JSON text).`,
    );
  }
  return undefined;
}

export function sourceSummary(
  source: TLoadedSource,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  if (source.kind === "inline") return { kind: "inline" };
  return {
    kind: "file",
    path: source.file.relativePath,
    format: "json",
    size: source.size,
    ...extra,
  };
}

/**
 * Runs the same streaming visitor for both source kinds. Inline values are
 * serialized and fed through the byte parser, so query semantics are identical
 * for inline data and files.
 */
export function parseSourceStream(
  source: TLoadedSource,
  visitor: IJsonVisitor,
  options: IParseOptions = {},
): IParseResult {
  if (source.kind === "inline") {
    const bytes = new TextEncoder().encode(serializeValue(source.value));
    return parseJsonBytes(bytes, visitor, options);
  }
  return parseFile(source.file.absolutePath, visitor, options);
}
