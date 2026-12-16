import { z } from "zod";
import {
  type IOutputSink,
  assertExpectedSha256,
  normalizeExpectedSha256,
  writeAtomically,
} from "../shared/files.ts";
import { type JValue, serializeValue, toOutput } from "../shared/model.ts";
import {
  type INodeRange,
  type INodeStart,
  parseFile,
  type TContainerKind,
  type TScalarKind,
} from "../shared/parser.ts";
import { fileMode, prepareOutput } from "../shared/output.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { loadSource, sourceSummary } from "../shared/source.ts";
import { DISCARD_SINK, TextSinkWriter } from "../shared/stream.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  data: z.unknown().optional().describe(
    "Inline JSON value to format. Provide data or file, not both. Without outputPath the formatted text is returned inline.",
  ),
  file: z.string().optional().describe(
    "Path to a JSON file to format. Provide data or file, not both. For file sources outputPath is required (use the same path for in-place formatting).",
  ),
  mode: z.enum(["pretty", "minify"]).describe(
    'Formatting mode: "pretty" adds indentation and newlines; "minify" removes all insignificant whitespace.',
  ),
  indent: z.number().int().min(1).max(8).optional().describe(
    "Spaces per indentation level in pretty mode. Default 2. Ignored by minify.",
  ),
  trailingNewline: z.boolean().optional().describe(
    "Append a final newline. Default true for pretty, false for minify.",
  ),
  outputPath: z.string().optional().describe(
    "File to write (required for file sources). The same path as file means in-place formatting; any other path writes a formatted copy.",
  ),
  overwrite: z.boolean().optional().describe(
    "Allow replacing an existing outputPath that is different from the source file. Default false.",
  ),
  expectedSha256: z.string().optional().describe(
    "Optional SHA-256 of the source file. If the file changed, formatting is rejected with CONTENT_HASH_MISMATCH and nothing is written.",
  ),
  dryRun: z.boolean().optional().describe(
    "Validate the source and run the formatter without writing the target. Default false.",
  ),
});

interface IFormatOptions {
  pretty: boolean;
  indentUnit: string;
  trailingNewline: boolean;
}

function scalarText(value: JValue): string {
  return serializeValue(value);
}

/**
 * Streams formatted JSON directly from parser events. Memory stays bounded:
 * only the nesting stack and a small output buffer are kept.
 */
function formatJsonStream(
  filePath: string,
  sink: IOutputSink,
  options: IFormatOptions,
): void {
  const writer = new TextSinkWriter(sink);
  const kinds: TContainerKind[] = [];
  const childCounts: number[] = [];
  const indent = (depth: number): string =>
    options.pretty ? options.indentUnit.repeat(depth) : "";

  const writeChildPrefix = (
    depth: number,
    path: readonly (string | number)[],
  ) => {
    if (depth === 0) return;
    const parentIndex = depth - 1;
    if ((childCounts[parentIndex] ?? 0) > 0) writer.write(",");
    childCounts[parentIndex] = (childCounts[parentIndex] ?? 0) + 1;
    if (options.pretty) writer.write(`\n${indent(depth)}`);
    const parentKind = kinds[parentIndex];
    if (parentKind === "object") {
      writer.write(`${JSON.stringify(String(path[path.length - 1]))}${options.pretty ? ": " : ":"}`);
    }
  };

  const visitor = {
    onContainerStart(
      path: readonly (string | number)[],
      kind: TContainerKind,
      _start: INodeStart,
      depth: number,
    ) {
      writeChildPrefix(depth, path);
      writer.write(kind === "object" ? "{" : "[");
      kinds[depth] = kind;
      childCounts[depth] = 0;
    },
    onScalar(
      path: readonly (string | number)[],
      _kind: TScalarKind,
      value: JValue,
      _range: INodeRange,
      depth: number,
    ) {
      writeChildPrefix(depth, path);
      writer.write(scalarText(value));
    },
    onContainerEnd(
      _path: readonly (string | number)[],
      kind: TContainerKind,
      _range: INodeRange,
      _childCount: number,
      _lastChildEnd: number | null,
      depth: number,
    ) {
      const count = childCounts[depth] ?? 0;
      if (options.pretty && count > 0) {
        writer.write(`\n${indent(depth)}`);
      }
      writer.write(kind === "object" ? "}" : "]");
    },
  };

  parseFile(filePath, visitor);
  if (options.trailingNewline) writer.write("\n");
  writer.flush();
}

export function toolMeta() {
  return {
    name: "json_format",
    title: "Prettify or Minify JSON",
    description:
      "Reformat a JSON document without changing its value, key order or number lexemes: mode=pretty adds indentation/newlines; mode=minify removes insignificant whitespace. " +
      "For inline data, returns the formatted text and, when outputPath is given, writes it there. " +
      "For JSON files, outputPath is required (same path = in-place) and formatting streams directly from parser events to a temporary file with bounded memory, so it works for huge files; the whole document is validated (including duplicate keys) and the target is replaced atomically only on success. " +
      "Use json_set/json_remove/json_patch for targeted edits that preserve existing formatting; use json_format when a full reformat is intended.",
    tags: ["write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const source = loadSource(parsed as Record<string, unknown>);
    const pretty = parsed.mode === "pretty";
    const indent = parsed.indent ?? 2;
    const trailingNewline = parsed.trailingNewline ?? pretty;
    const dryRun = parsed.dryRun ?? false;
    const expected = normalizeExpectedSha256(parsed.expectedSha256);
    const options: IFormatOptions = {
      pretty,
      indentUnit: " ".repeat(indent),
      trailingNewline,
    };

    if (source.kind === "inline") {
      if (expected) {
        throw new ToolError(
          "INVALID_INPUT",
          "expectedSha256 only applies to file sources. Omit it when using inline data.",
        );
      }
      const output = prepareOutput(null, parsed.outputPath, parsed.overwrite ?? false, {
        required: false,
      });
      const text = serializeValue(source.value, {
        pretty,
        indentUnit: options.indentUnit,
        trailingNewline,
      });
      const bytes = new TextEncoder().encode(text);
      const response: Record<string, unknown> = {
        ok: true,
        source: { kind: "inline" },
        mode: parsed.mode,
        text,
        bytes: bytes.length,
        ...(pretty ? {} : { value: toOutput(source.value) }),
      };
      if (output) {
        if (dryRun) {
          response.dryRun = true;
          response.plannedOutputPath = output.target.relativePath;
        } else {
          const written = writeAtomically(output.target.absolutePath, (sink) => sink.write(bytes));
          response.target = {
            path: output.target.relativePath,
            inPlace: false,
            bytesWritten: written.bytesWritten,
            sha256: written.sha256,
          };
        }
      }
      return response;
    }

    const output = prepareOutput(source.file.absolutePath, parsed.outputPath, parsed.overwrite ?? false, {
      required: true,
    })!;
    if (expected) assertExpectedSha256(source.file.absolutePath, expected);

    const base = {
      ok: true,
      source: sourceSummary(source),
      mode: parsed.mode,
    };

    if (dryRun) {
      formatJsonStream(source.file.absolutePath, DISCARD_SINK, options);
      return {
        ...base,
        changed: true,
        dryRun: true,
        target: {
          path: output.target.relativePath,
          inPlace: output.sameFile,
          planned: true,
        },
      };
    }

    const written = writeAtomically(
      output.target.absolutePath,
      (sink) => formatJsonStream(source.file.absolutePath, sink, options),
      {
        mode: output.existed
          ? fileMode(output.target.absolutePath) ?? fileMode(source.file.absolutePath)
          : fileMode(source.file.absolutePath),
      },
    );

    return {
      ...base,
      changed: true,
      dryRun: false,
      target: {
        path: output.target.relativePath,
        inPlace: output.sameFile,
        bytesWritten: written.bytesWritten,
        sha256: written.sha256,
      },
    };
  } catch (error) {
    return toFailure(error);
  }
}
