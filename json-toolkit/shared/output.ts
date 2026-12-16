import * as path from "node:path";
import {
  fileExists,
  type IResolvedFile,
  resolveTargetFile,
} from "./files.ts";
import { ToolError } from "./result.ts";

export interface IPreparedOutput {
  target: IResolvedFile;
  /** True when the target is the same file as the source. */
  sameFile: boolean;
  /** True when a file already existed at the target path. */
  existed: boolean;
}

function canonicalForCompare(filePath: string): string {
  const resolved = path.resolve(filePath);
  return Deno.build.os === "windows" ? resolved.toLowerCase() : resolved;
}

/**
 * Validates outputPath and overwrite semantics.
 * - sourcePathAbs is null for inline sources.
 * - A file source requires an explicit outputPath (use the same path for in-place).
 * - Replacing an existing file different from the source requires overwrite=true.
 */
export function prepareOutput(
  sourcePathAbs: string | null,
  outputPath: unknown,
  overwrite: boolean,
  options: { required: boolean },
): IPreparedOutput | undefined {
  if (outputPath === undefined || outputPath === null || outputPath === "") {
    if (options.required) {
      throw new ToolError(
        "INVALID_INPUT",
        "outputPath is required when the source is a file. Set outputPath to the same file path for an in-place edit, or to a different path to write a copy.",
        { hint: "Use the same path as file for in-place edits; json_set/remove/patch never write implicitly." },
      );
    }
    if (outputPath === null) {
      throw new ToolError("INVALID_INPUT", "outputPath must be a non-empty string when provided.");
    }
    return undefined;
  }
  if (typeof outputPath !== "string") {
    throw new ToolError("INVALID_INPUT", "outputPath must be a non-empty string.");
  }

  const target = resolveTargetFile(outputPath);
  const existed = fileExists(target.absolutePath);
  const sameFile = sourcePathAbs !== null &&
    canonicalForCompare(target.absolutePath) === canonicalForCompare(sourcePathAbs);

  if (existed && !sameFile && !overwrite) {
    throw new ToolError(
      "OUTPUT_EXISTS",
      `The output file "${target.relativePath}" already exists and is different from the source.`,
      {
        details: { outputPath: target.relativePath },
        hint: "Pass overwrite=true to replace an existing output file, or choose a new outputPath.",
      },
    );
  }

  return { target, sameFile, existed };
}

export function fileMode(filePath: string): number | undefined {
  try {
    return Deno.statSync(filePath).mode ?? undefined;
  } catch {
    return undefined;
  }
}
