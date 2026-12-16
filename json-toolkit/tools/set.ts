import { z } from "zod";
import {
  assertExpectedSha256,
  normalizeExpectedSha256,
  writeAtomically,
} from "../shared/files.ts";
import { serializeValue, toOutput } from "../shared/model.ts";
import { applyEditsToFile, planSetValue } from "../shared/mutate.ts";
import { fileMode, prepareOutput } from "../shared/output.ts";
import { formatPointer, parsePath } from "../shared/path.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import {
  loadSource,
  readValueArgument,
  sourceSummary,
} from "../shared/source.ts";
import { parseArgs } from "../shared/tooling.ts";
import { setAtPath } from "../shared/tree.ts";

const inputSchema = z.object({
  data: z.unknown().optional().describe(
    "Inline JSON value to mutate. Provide data or file, not both. Without outputPath the updated value is returned inline.",
  ),
  file: z.string().optional().describe(
    "Path to a JSON file to mutate. Provide data or file, not both. For file sources outputPath is required (use the same path for in-place editing).",
  ),
  path: z.unknown().describe(
    'Exact location to set. Dotted shorthand ("users.1.name"), JSON Pointer ("/users/1/name"), or array of segments. Use "" or [] for the document root. No wildcards.',
  ),
  value: z.unknown().optional().describe(
    "New JSON value (any type, including null). Omit when using valueJson. Provide exactly one of value or valueJson.",
  ),
  valueJson: z.string().optional().describe(
    'Exact JSON text for the new value, e.g. "9007199254740993" or "{\\"id\\":1}". Use this to preserve large numbers or exact literals. Provide exactly one of value or valueJson.',
  ),
  createParents: z.boolean().optional().describe(
    "When true (default false), a missing object key path is created, wrapping the new value in new objects for remaining segments. An array accepts only its next append index. Existing scalar values are never overwritten implicitly as parents.",
  ),
  outputPath: z.string().optional().describe(
    "File to write (required for file sources). The same path as file means in-place editing; any other path writes a copy. Writes are atomic and stream the untouched bytes.",
  ),
  overwrite: z.boolean().optional().describe(
    "Allow replacing an existing outputPath that is different from the source file. Default false.",
  ),
  expectedSha256: z.string().optional().describe(
    "Optional SHA-256 of the source file (from json_validate or a previous write). If the file changed, the edit is rejected with CONTENT_HASH_MISMATCH and nothing is written.",
  ),
  dryRun: z.boolean().optional().describe(
    "Validate and plan without writing the target file. Default false. For inline data the updated value is still returned.",
  ),
});

export function toolMeta() {
  return {
    name: "json_set",
    title: "Set JSON Value by Path",
    description:
      "Insert or update a JSON value at an exact path: creates/replaces an object key, replaces an array element, or appends to an array when the index equals its length. " +
      "With createParents=true, missing object paths are created and wrapped in new objects; arrays only accept their next append index. No wildcards. " +
      "For inline data, returns the updated document (and optionally writes it to outputPath). " +
      "For JSON files, outputPath is required (same path = in-place) and the edit is formatting-preserving: only the target value (and new member, if any) changes, untouched bytes including number lexemes are copied unchanged. Writes are atomic, support dryRun and expectedSha256, and verify the whole source as JSON first. Use json_patch for several operations that must succeed together.",
    tags: ["write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    if (parsed.path === undefined) {
      throw new ToolError(
        "INVALID_INPUT",
        'path is required. Use "" or [] to address the document root.',
      );
    }
    const source = loadSource(parsed as Record<string, unknown>);
    const target = parsePath(parsed.path, "path");
    const targetPointer = formatPointer(target);
    const value = readValueArgument(parsed as Record<string, unknown>, "value", true)!;
    const createParents = parsed.createParents ?? false;
    const dryRun = parsed.dryRun ?? false;
    const expected = normalizeExpectedSha256(parsed.expectedSha256);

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
      const updated = setAtPath(source.value, target, value, createParents);
      const response: Record<string, unknown> = {
        ok: true,
        source: { kind: "inline" },
        path: targetPointer,
        changed: true,
        value: toOutput(updated),
      };
      if (output) {
        if (dryRun) {
          response.dryRun = true;
          response.plannedOutputPath = output.target.relativePath;
        } else {
          const text = serializeValue(updated, {
            pretty: true,
            indentUnit: "  ",
            trailingNewline: true,
          });
          const written = writeAtomically(
            output.target.absolutePath,
            (sink) => sink.write(new TextEncoder().encode(text)),
          );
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

    const edits = planSetValue(source.file.absolutePath, target, value, createParents);
    const base = {
      ok: true,
      source: sourceSummary(source),
      path: targetPointer,
      action: "set",
    };

    if (dryRun) {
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

    const written = applyEditsToFile(
      source.file.absolutePath,
      edits,
      output.target.absolutePath,
      { mode: output.existed ? fileMode(output.target.absolutePath) ?? fileMode(source.file.absolutePath) : fileMode(source.file.absolutePath) },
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
