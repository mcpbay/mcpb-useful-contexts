import { createHash } from "node:crypto";
import * as path from "node:path";
import {
  LANGUAGE_BY_EXTENSION,
  LANGUAGE_BY_FILENAME,
} from "./constants.ts";

export interface IFileAnalysis {
  /** Lowercase sha256 hex digest of the file content. */
  contentHash: string;
  /** Size in bytes. */
  size: number;
  /** Number of lines (0 for an empty file). */
  lines: number;
  /** Language derived from the file name/extension (or "unknown"). */
  language: string;
}

export function detectLanguage(filePath: string): string {
  const base = path.basename(filePath).toLowerCase();
  const byFilename = LANGUAGE_BY_FILENAME[base];

  if (byFilename) {
    return byFilename;
  }

  if (base.startsWith("dockerfile.")) {
    return "dockerfile";
  }

  const extension = path.extname(base);

  if (extension && LANGUAGE_BY_EXTENSION[extension]) {
    return LANGUAGE_BY_EXTENSION[extension];
  }

  return "unknown";
}

/**
 * Reads the file once and computes sha256 hash, byte size, line count and language.
 * Streams the content so large files do not need to fit in memory.
 */
export async function analyzeFile(absolutePath: string): Promise<IFileAnalysis> {
  const hash = createHash("sha256");
  const file = await Deno.open(absolutePath, { read: true });
  const buffer = new Uint8Array(64 * 1024);

  let size = 0;
  let newlineCount = 0;
  let lastByte = -1;

  try {
    while (true) {
      const bytesRead = await file.read(buffer);

      if (bytesRead === null) {
        break;
      }

      if (bytesRead === 0) {
        continue;
      }

      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);

      for (let index = 0; index < bytesRead; index++) {
        if (chunk[index] === 0x0a) {
          newlineCount++;
        }
      }

      size += bytesRead;
      lastByte = chunk[bytesRead - 1] ?? -1;
    }
  } finally {
    file.close();
  }

  const lines = size === 0 ? 0 : newlineCount + (lastByte === 0x0a ? 0 : 1);

  return {
    contentHash: hash.digest("hex"),
    size,
    lines,
    language: detectLanguage(absolutePath),
  };
}
