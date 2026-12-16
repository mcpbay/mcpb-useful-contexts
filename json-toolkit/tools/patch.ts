import * as path from "node:path";
import { z } from "zod";
import {
  assertExpectedSha256,
  normalizeExpectedSha256,
  writeAtomically,
} from "../shared/files.ts";
import { serializeValue, toOutput } from "../shared/model.ts";
import { fileMode, prepareOutput } from "../shared/output.ts";
import {
  applyPatchToTree,
  commitWorkingFile,
  executeFilePatch,
  parsePatchOperations,
} from "../shared/patch.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { loadSource, sourceSummary } from "../shared/source.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  data: z.unknown().optional().describe(
    "Inline JSON value to patch. Provide data or file, not both. Without outputPath the patched value is returned inline.",
  ),
  file: z.string().optional().describe(
    "Path to a JSON file to patch. Provide data or file, not both. For file sources outputPath is required (use the same path for in-place editing).",
  ),
  operations: z.array(z.unknown()).min(1).describe(
    'Ordered RFC 6902 operations. Each object has op ("add" | "remove" | "replace" | "move" | "copy" | "test"), path (dotted shorthand, JSON Pointer, or array of segments; "" or [] is the root), from (required for move/copy), and value/valueJson (required for add/replace/test). No other fields are allowed. Example: [{"op":"test","path":"users.0.role","value":"guest"},{"op":"replace","path":"users.0.role","value":"admin"}].',
  ),
  outputPath: z.string().optional().describe(
    "File to write (required for file sources). The same path as file means in-place editing; any other path writes a copy. All operations run against temporary files first; the target is replaced only if every operation succeeds.",
  ),
  overwrite: z.boolean().optional().describe(
    "Allow replacing an existing outputPath that is different from the source file. Default false.",
  ),
  expectedSha256: z.string().optional().describe(
    "Optional SHA-256 of the original source file (from json_validate or a previous write). If the file changed, the patch is rejected with CONTENT_HASH_MISMATCH and nothing is written.",
  ),
  dryRun: z.boolean().optional().describe(
    "Run every operation against temporary data/files to validate the full patch, but do not write the target. Default false.",
  ),
});

export function toolMeta() {
  return {
    name: "json_patch",
    title: "Apply Atomic JSON Patch",
    description:
      "Apply an ordered list of RFC 6902 operations (add, remove, replace, move, copy, test) as one atomic change: if any operation fails, nothing is written. " +
      "Operations run sequentially and each sees the result of the previous one. " +
      'add: object keys are set/replaced; on arrays the value is inserted BEFORE the given index (0..length) and "-" appends; a root add replaces the whole document. ' +
      "remove/replace/test require the target to exist; remove cannot target the root. move/copy copy the value at from (move removes it first, then adds at path using the resulting document); moving into a descendant is rejected; moving to the same path is a no-op. " +
      "test performs deep equality (object key order ignored; numbers compared by exact decimal value, so 1 and 1.0 are equal). " +
      "Use valueJson instead of value for exact numbers/literals; objects in test ignore key order. " +
      "For files, outputPath is required (same path = in-place). The patch runs against temporary files, validates each intermediate document, preserves untouched bytes and only commits the final target atomically; expectedSha256 and dryRun are supported. Inserted literal values are formatted for their target container; copy/move insert the original value bytes.",
    tags: ["write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const operations = parsePatchOperations(parsed.operations);
    const source = loadSource(parsed as Record<string, unknown>);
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
      const result = applyPatchToTree(source.value, operations);
      const response: Record<string, unknown> = {
        ok: true,
        source: { kind: "inline" },
        changed: result.changed,
        operations: operations.length,
        value: toOutput(result.root),
      };
      if (output) {
        if (dryRun) {
          response.dryRun = true;
          response.plannedOutputPath = output.target.relativePath;
        } else if (result.changed) {
          const text = serializeValue(result.root, {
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

    const targetDirectory = path.dirname(output.target.absolutePath);
    const workDir = Deno.makeTempDirSync({
      dir: targetDirectory,
      prefix: ".json-toolkit-patch-",
    });

    try {
      const result = executeFilePatch(source.file.absolutePath, operations, workDir);
      const base = {
        ok: true,
        source: sourceSummary(source),
        operations: operations.length,
      };

      if (!result.changed || result.finalPath === null) {
        return {
          ...base,
          changed: false,
          dryRun,
        };
      }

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

      const written = commitWorkingFile(result.finalPath, output.target.absolutePath, {
        mode: output.existed
          ? fileMode(output.target.absolutePath) ?? fileMode(source.file.absolutePath)
          : fileMode(source.file.absolutePath),
      });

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
    } finally {
      try {
        Deno.removeSync(workDir, { recursive: true });
      } catch {
        // Best-effort cleanup; the target was never stored inside workDir.
      }
    }
  } catch (error) {
    return toFailure(error);
  }
}
