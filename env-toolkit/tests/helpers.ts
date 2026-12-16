import * as path from "node:path";

// deno-lint-ignore no-explicit-any
export type AnyRecord = Record<string, any>;

export async function withTempProject(
  fn: (root: string) => Promise<void> | void,
): Promise<void> {
  const originalCwd = Deno.cwd();
  const root = await Deno.makeTempDir({ prefix: "mcpb-env-toolkit-test-" });
  Deno.chdir(root);
  try {
    await fn(root);
  } finally {
    Deno.chdir(originalCwd);
    try {
      await Deno.remove(root, { recursive: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

export function projectPath(root: string, relativePath: string): string {
  return path.join(root, ...relativePath.split("/"));
}

export function writeProjectFile(
  root: string,
  relativePath: string,
  content: string | Uint8Array,
): void {
  const absolute = projectPath(root, relativePath);
  Deno.mkdirSync(path.dirname(absolute), { recursive: true });
  Deno.writeFileSync(
    absolute,
    typeof content === "string" ? new TextEncoder().encode(content) : content,
  );
}

export function readProjectFile(root: string, relativePath: string): string {
  return Deno.readTextFileSync(projectPath(root, relativePath));
}

export async function callTool(
  handler: (args: Record<string, unknown>) => Promise<AnyRecord> | AnyRecord,
  args: Record<string, unknown> = {},
): Promise<AnyRecord> {
  return await handler(args);
}
