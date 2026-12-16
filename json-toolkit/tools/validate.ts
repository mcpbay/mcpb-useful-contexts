import { z } from "zod";
import {
  resolveExistingFile,
  sha256FileSync,
} from "../shared/files.ts";
import {
  JsonSyntaxError,
  parseFile,
  type TContainerKind,
  type TScalarKind,
} from "../shared/parser.ts";
import { toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  file: z.string().describe(
    "Path to the JSON file to validate, relative to the project root (or an absolute path / file:// URI inside the project).",
  ),
});

export function toolMeta() {
  return {
    name: "json_validate",
    title: "Validate JSON",
    description:
      "Validate a JSON file with strict JSON rules (no comments, trailing commas, or duplicate object keys). " +
      "Streams the file with bounded memory. " +
      "Returns valid=true with root type, size and sha256, or valid=false with a precise syntax error (line, column, offset, code). " +
      "The returned sha256 is also the revision token to pass as expectedSha256 to mutating tools.",
    tags: ["read", "write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const file = resolveExistingFile(parsed.file);
    const size = Deno.statSync(file.absolutePath).size;
    const sha256 = sha256FileSync(file.absolutePath);

    let rootType: TContainerKind | TScalarKind | null = null;
    let rootChildren: number | undefined;

    const visitor = {
      onContainerStart(
        path: readonly (string | number)[],
        kind: TContainerKind,
      ) {
        if (path.length === 0) rootType = kind;
      },
      onScalar(
        path: readonly (string | number)[],
        kind: TScalarKind,
      ) {
        if (path.length === 0) rootType = kind;
      },
      onContainerEnd(
        path: readonly (string | number)[],
        _kind: TContainerKind,
        _range: unknown,
        childCount: number,
      ) {
        if (path.length === 0) rootChildren = childCount;
      },
    };

    try {
      parseFile(file.absolutePath, visitor);
    } catch (error) {
      if (error instanceof JsonSyntaxError) {
        return {
          ok: true,
          valid: false,
          file: { path: file.relativePath, format: "json", size, sha256 },
          error: {
            code: error.code,
            message: error.message,
            line: error.line,
            column: error.column,
            offset: error.offset,
            ...(error.pointer !== undefined ? { pointer: error.pointer } : {}),
          },
        };
      }
      throw error;
    }

    return {
      ok: true,
      valid: true,
      file: { path: file.relativePath, format: "json", size, sha256 },
      root: {
        type: rootType,
        ...(rootChildren !== undefined ? { children: rootChildren } : {}),
      },
    };
  } catch (error) {
    return toFailure(error);
  }
}
