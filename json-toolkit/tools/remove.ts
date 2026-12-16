import { z } from "zod";
import {
  assertExpectedSha256,
  normalizeExpectedSha256,
  writeAtomically,
} from "../shared/files.ts";
import { serializeValue, toOutput } from "../shared/model.ts";
import {
  applyEditsToFile,
  planRemovePaths,
  validateRemovalPaths,
} from "../shared/mutate.ts";
import { fileMode, prepareOutput } from "../shared/output.ts";
import { parsePath, type TPath } from "../shared/path.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import {
  loadSource,
  sourceSummary,
} from "../shared/source.ts";
import { parseArgs } from "../shared/tooling.ts";
import { removePathsFromTree } from "../shared/tree.ts";

const inputSchema = z.object({
  data: z.unknown().optional().describe(
    "Inline JSON value to mutate. Provide data or file, not both. Without outputPath the updated value is returned inline.",
  ),
  file: z.string().optional().describe(
    "Path to a JSON file to mutate. Provide data or file, not both. For file sources outputPath is required (use the same path for in-place editing).",
  ),
  paths: z.array(z.unknown()).min(1).describe(
    'Exact locations to remove. Each item accepts dotted shorthand ("users.1"), a JSON Pointer ("/users/1"), or an array of segments. Removing the document root is not allowed, and paths in the same call must not be duplicates or overlap (one ancestor of another).',
  ),
  ignoreMissing: z.boolean().optional().describe(
    "When true, paths that do not exist are skipped. Default false (a missing path fails the whole call and writes nothing).",
  ),
  outputPath: z.string().optional().describe(
    "File to write (required for file sources). The same path as file means in-place editing; any other path writes a copy. Unaffected bytes stay byte-for-byte identical.",
  ),
  overwrite: z.boolean().optional().describe(
    "Allow replacing an existing outputPath that is different from the source file. Default false.",
  ),
  expectedSha256: z.string().optional().describe(
    "Optional SHA-256 of the source file. If the file changed, the removal is rejected with CONTENT_HASH_MISMATCH and nothing is written.",
  ),
  dryRun: z.boolean().optional().describe(
    "Validate and plan without writing the target file. Default false.",
  ),
});

export function toolMeta() {
  return {
    name: "json_remove",
    title: "Remove JSON Values by Path",
    description:
      "Remove one or more exact paths from a JSON document, cleanly removing the associated comma while preserving the surrounding formatting. " +
      "Array elements are removed by index; removing several indices of the same array uses their original indices. Overlapping/duplicate paths are rejected before any change. " +
      "missing paths fail atomically unless ignoreMissing=true, in which case they are skipped and reported. " +
      "For inline data, returns the updated value and optionally writes outputPath. For files, outputPath is required (same path = in-place); the whole source is validated, writes are atomic and support dryRun/expectedSha256. Removing the root is not allowed.",
    tags: ["write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const source = loadSource(parsed as Record<string, unknown>);
    const paths: TPath[] = parsed.paths.map((item, index) => parsePath(item, `paths[${index}]`));
    validateRemovalPaths(paths);
    const ignoreMissing = parsed.ignoreMissing ?? false;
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
      const result = removePathsFromTree(source.value, paths, ignoreMissing);
      const changed = result.removed.length > 0;
      const response: Record<string, unknown> = {
        ok: true,
        source: { kind: "inline" },
        changed,
        removed: result.removed,
        ...(result.missing.length > 0 ? { missing: result.missing } : {}),
        value: toOutput(result.root),
      };
      if (output) {
        if (dryRun) {
          response.dryRun = true;
          response.plannedOutputPath = output.target.relativePath;
        } else if (changed) {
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

    const plan = planRemovePaths(source.file.absolutePath, paths, ignoreMissing);
    if (plan.missing.length > 0 && !ignoreMissing) {
      throw new ToolError(
        "PATH_NOT_FOUND",
        `No value exists at path "${plan.missing[0]}"; nothing was removed.`,
        {
          details: { missing: plan.missing },
          hint: "Check the path with json_read or json_find, or pass ignoreMissing=true to skip absent paths.",
        },
      );
    }

    const base = {
      ok: true,
      source: sourceSummary(source),
      removed: plan.found,
      ...(plan.missing.length > 0 ? { missing: plan.missing } : {}),
    };

    if (plan.found.length === 0) {
      return {
        ...base,
        changed: false,
        dryRun,
        ...(dryRun ? { target: { path: output.target.relativePath, inPlace: output.sameFile, planned: true } } : {}),
      };
    }

    if (dryRun) {
      return {
        ...base,
        changed: true,
        dryRun: true,
        target: { path: output.target.relativePath, inPlace: output.sameFile, planned: true },
      };
    }

    const written = applyEditsToFile(
      source.file.absolutePath,
      plan.edits,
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
