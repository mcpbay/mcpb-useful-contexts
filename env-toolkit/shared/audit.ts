import * as path from "node:path";

export const AUDIT_FILE = ".env-audit.jsonl";

/**
 * Best-effort local audit trail. Entries never contain secret values, expanded
 * arguments, stdout/stderr or comparison guesses.
 */
export function appendAudit(
  rootDir: string,
  entry: Record<string, unknown>,
): void {
  try {
    const file = path.join(path.resolve(rootDir), AUDIT_FILE);
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      ...entry,
    }) + "\n";
    Deno.writeTextFileSync(file, line, { append: true, create: true });
  } catch {
    // Auditing must never break the primary operation.
  }
}
