import * as path from "node:path";
import {
  LIMITS,
  LOCK_DIR_NAME,
  SCHEMA_VERSION,
  STORE_FILENAME,
  TEMP_FILE_PREFIX,
} from "./constants.ts";
import {
  compareStrings,
  compareSymbols,
  formatIssues,
  storeSchema,
  type TStoredEntry,
  type TStoreData,
  type TTagDefinition,
} from "./schemas.ts";
import { getErrorMessage, ToolError } from "./result.ts";

export interface IMutationOutcome<T> {
  changed: boolean;
  value: T;
}

export function getStorePath(rootDir: string): string {
  return path.join(path.resolve(rootDir), STORE_FILENAME);
}

export function createEmptyStore(): TStoreData {
  return {
    schemaVersion: SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    tags: {},
    files: {},
  };
}

export function loadStore(rootDir: string): TStoreData {
  const storePath = getStorePath(rootDir);
  let text: string;

  try {
    text = Deno.readTextFileSync(storePath);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return createEmptyStore();
    }

    throw new ToolError(
      "STORE_IO_ERROR",
      `Could not read "${STORE_FILENAME}": ${getErrorMessage(error)}`,
    );
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ToolError(
      "STORE_CORRUPT",
      `"${STORE_FILENAME}" is not valid JSON: ${getErrorMessage(error)}`,
      {
        hint: "Restore the file from version control or fix the JSON manually. The tools will not overwrite a corrupt store.",
      },
    );
  }

  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    const version = (parsed as Record<string, unknown>).schemaVersion;

    if (typeof version === "number" && version !== SCHEMA_VERSION) {
      throw new ToolError(
        "STORE_VERSION_UNSUPPORTED",
        `Unsupported store schemaVersion ${version}; this context supports version ${SCHEMA_VERSION}.`,
        {
          details: { found: version, supported: SCHEMA_VERSION },
          hint: "Update the file-metadata context or migrate the store manually before writing to it.",
        },
      );
    }
  }

  const result = storeSchema.safeParse(parsed);

  if (!result.success) {
    throw new ToolError(
      "STORE_CORRUPT",
      `"${STORE_FILENAME}" does not match the expected store schema.`,
      {
        details: { issues: formatIssues(result.error) },
        hint: "Restore the file from version control or fix the reported fields manually. The tools will not overwrite a corrupt store.",
      },
    );
  }

  return result.data;
}

function canonicalizeEntry(entry: TStoredEntry): TStoredEntry {
  return {
    kind: entry.kind,
    summary: entry.summary,
    symbols: entry.symbols
      .map((symbol) => ({
        name: symbol.name,
        kind: symbol.kind,
        exported: symbol.exported,
      }))
      .sort(compareSymbols),
    tags: Array.from(new Set(entry.tags)).sort(compareStrings),
    language: entry.language,
    contentHash: entry.contentHash,
    size: entry.size,
    lines: entry.lines,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

/**
 * Returns a copy of the store with deterministic key/property ordering so that
 * git diffs stay clean.
 */
export function canonicalizeStore(store: TStoreData): TStoreData {
  const tags: Record<string, TTagDefinition> = {};

  for (const key of Object.keys(store.tags).sort(compareStrings)) {
    const definition = store.tags[key]!;
    tags[key] = {
      description: definition.description,
      createdAt: definition.createdAt,
      updatedAt: definition.updatedAt,
    };
  }

  const files: Record<string, TStoredEntry> = {};

  for (const key of Object.keys(store.files).sort(compareStrings)) {
    files[key] = canonicalizeEntry(store.files[key]!);
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    updatedAt: store.updatedAt,
    tags,
    files,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireLock(rootDir: string): Promise<() => void> {
  const lockDir = path.join(path.resolve(rootDir), LOCK_DIR_NAME);
  const startedAt = Date.now();

  while (true) {
    try {
      Deno.mkdirSync(lockDir);

      try {
        Deno.writeTextFileSync(
          path.join(lockDir, "owner.json"),
          JSON.stringify({
            pid: Deno.pid,
            acquiredAt: new Date().toISOString(),
          }),
        );
      } catch {
        // Owner info is only informational.
      }

      let released = false;

      return () => {
        if (released) {
          return;
        }

        released = true;

        try {
          Deno.removeSync(lockDir, { recursive: true });
        } catch {
          // Another process may have broken the stale lock already.
        }
      };
    } catch (error) {
      if (!(error instanceof Deno.errors.AlreadyExists)) {
        throw new ToolError(
          "STORE_IO_ERROR",
          `Could not create the metadata store lock "${LOCK_DIR_NAME}": ${getErrorMessage(error)}`,
          {
            hint: "Check that the project root is writable.",
          },
        );
      }

      try {
        const stat = Deno.statSync(lockDir);
        const modifiedAt = stat.mtime?.getTime() ?? Date.now();

        if (Date.now() - modifiedAt > LIMITS.LOCK_STALE_MS) {
          try {
            Deno.removeSync(lockDir, { recursive: true });
          } catch {
            // Retry and let the next iteration handle it.
          }

          continue;
        }
      } catch {
        // The lock disappeared between mkdir and stat; retry immediately.
        continue;
      }

      if (Date.now() - startedAt > LIMITS.LOCK_TIMEOUT_MS) {
        throw new ToolError(
          "LOCK_TIMEOUT",
          `Timed out after ${LIMITS.LOCK_TIMEOUT_MS} ms waiting for the metadata store lock.`,
          {
            hint: "Another tool call is probably writing the store. Retry the call.",
          },
        );
      }

      await sleep(LIMITS.LOCK_RETRY_DELAY_MS);
    }
  }
}

function writeStoreAtomically(rootDir: string, store: TStoreData): void {
  const rootAbs = path.resolve(rootDir);
  const storePath = getStorePath(rootAbs);
  const tempPath = path.join(
    rootAbs,
    `${TEMP_FILE_PREFIX}${Deno.pid}-${crypto.randomUUID()}`,
  );
  const content = `${JSON.stringify(store, null, 2)}\n`;

  try {
    Deno.writeTextFileSync(tempPath, content);

    try {
      Deno.renameSync(tempPath, storePath);
    } catch {
      // Fallback for platforms/filesystems where rename cannot replace an existing file.
      try {
        Deno.removeSync(storePath);
      } catch (removeError) {
        if (!(removeError instanceof Deno.errors.NotFound)) {
          throw removeError;
        }
      }

      Deno.renameSync(tempPath, storePath);
    }
  } catch (error) {
    throw new ToolError(
      "STORE_IO_ERROR",
      `Could not write "${STORE_FILENAME}": ${getErrorMessage(error)}`,
      {
        hint: "Check that the project root is writable.",
      },
    );
  } finally {
    try {
      Deno.removeSync(tempPath);
    } catch {
      // Temp file was already renamed or never created.
    }
  }
}

/**
 * Runs a mutation against the store under an exclusive lock. The store is re-read
 * inside the lock. When the mutator reports no changes, the file is not written.
 */
export async function mutateStore<T>(
  rootDir: string,
  mutate: (store: TStoreData) => IMutationOutcome<T>,
): Promise<T> {
  const release = await acquireLock(rootDir);

  try {
    const store = loadStore(rootDir);
    const outcome = mutate(store);

    if (outcome.changed) {
      store.updatedAt = new Date().toISOString();
      const canonical = canonicalizeStore(store);
      writeStoreAtomically(rootDir, canonical);
    }

    return outcome.value;
  } finally {
    release();
  }
}

export function findEntryKey(
  files: Record<string, TStoredEntry>,
  relativePath: string,
): string | null {
  if (Object.prototype.hasOwnProperty.call(files, relativePath)) {
    return relativePath;
  }

  const lower = relativePath.toLowerCase();
  const matches = Object.keys(files).filter(
    (key) => key.toLowerCase() === lower,
  );

  return matches.length === 1 ? matches[0]! : null;
}

export function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}
