import { createHash } from "node:crypto";
import * as path from "node:path";
import { getErrorMessage, ToolError } from "./result.ts";

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sha256Text(text: string): string {
  return sha256Bytes(new TextEncoder().encode(text));
}

export function normalizeExpectedSha256(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ToolError(
      "INVALID_INPUT",
      "expectedSha256 must be a 64-character hexadecimal SHA-256 digest.",
    );
  }
  const normalized = value.trim().toLowerCase().replace(/^sha256:/, "");
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new ToolError(
      "INVALID_INPUT",
      "expectedSha256 must be a 64-character hexadecimal SHA-256 digest.",
    );
  }
  return normalized;
}

export function assertExpectedSha256(
  actual: string | null,
  expected: string | undefined,
): void {
  if (!expected) return;
  if (actual === null) {
    throw new ToolError(
      "CONTENT_HASH_MISMATCH",
      "expectedSha256 was provided but the env file does not exist.",
      { details: { expected, actual: null } },
    );
  }
  if (actual !== expected) {
    throw new ToolError(
      "CONTENT_HASH_MISMATCH",
      "The env file changed since it was inspected: its SHA-256 no longer matches expectedSha256.",
      {
        details: { expected, actual },
        hint:
          "Re-read the file with env_keys, then retry the edit against the current content.",
      },
    );
  }
}

function fileExists(filePath: string): boolean {
  try {
    return Deno.statSync(filePath).isFile;
  } catch {
    return false;
  }
}

/**
 * Writes text atomically to targetAbs using a temp file in the same directory.
 * On any error the target is left untouched. Never includes content in errors.
 */
export function writeTextAtomically(
  targetAbs: string,
  text: string,
  options: { mode?: number } = {},
): { bytesWritten: number; sha256: string } {
  const dir = path.dirname(targetAbs);
  const tempPath = path.join(
    dir,
    `.${path.basename(targetAbs)}.${Deno.pid}.${crypto.randomUUID()}.tmp`,
  );
  const bytes = new TextEncoder().encode(text);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const mode = options.mode ?? 0o600;
  let file: Deno.FsFile | null = null;
  try {
    file = Deno.openSync(tempPath, {
      write: true,
      createNew: true,
      mode,
    });
    let offset = 0;
    while (offset < bytes.length) {
      const written = file.writeSync(bytes.subarray(offset));
      if (written === 0) throw new Error("Could not write output file.");
      offset += written;
    }
    file.syncSync();
    file.close();
    file = null;
    try {
      Deno.chmodSync(tempPath, mode);
    } catch {
      // Not supported on every platform/filesystem.
    }
    try {
      Deno.renameSync(tempPath, targetAbs);
    } catch (firstError) {
      // Windows and some filesystems do not replace an existing target with rename.
      if (!fileExists(targetAbs)) throw firstError;
      const backupPath = path.join(
        dir,
        `.${path.basename(targetAbs)}.${Deno.pid}.${crypto.randomUUID()}.bak`,
      );
      Deno.renameSync(targetAbs, backupPath);
      try {
        Deno.renameSync(tempPath, targetAbs);
      } catch (secondError) {
        try {
          Deno.renameSync(backupPath, targetAbs);
        } catch {
          // Best effort restore; the original remains at backupPath.
        }
        throw secondError;
      }
      try {
        Deno.removeSync(backupPath);
      } catch {
        // A stale backup is harmless; the new target is already in place.
      }
    }
    return { bytesWritten: bytes.length, sha256: hash };
  } catch (error) {
    if (file) {
      try {
        file.close();
      } catch {
        // ignore
      }
    }
    try {
      Deno.removeSync(tempPath);
    } catch {
      // temp file was already renamed or never created
    }
    if (error instanceof ToolError) throw error;
    throw new ToolError(
      "WRITE_ERROR",
      `Could not write the env file: ${getErrorMessage(error)}`,
    );
  }
}
