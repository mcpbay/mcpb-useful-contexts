import { z } from "zod";
import { appendAudit } from "../shared/audit.ts";
import { isSecretKey } from "../shared/classify.ts";
import { normalizeKey, parseEnv } from "../shared/envfile.ts";
import { resolveEnvPathForRead } from "../shared/paths.ts";
import { constantTimeEqual } from "../shared/random.ts";
import { toFailure, ToolError } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  file: z.string().optional().describe(
    'Project-relative .env file to inspect. Default ".env". Must be named .env or .env.<suffix>.',
  ),
  key: z.string().describe(
    "Non-secret environment variable name to check. Keys containing SECRET are refused.",
  ),
  expected: z.string().max(4096).describe(
    "Exact value to compare against. Returns only a boolean, never the stored value.",
  ),
});

export function toolMeta() {
  return {
    name: "env_equals",
    title: "Compare Public Env Value",
    description:
      'Check whether a non-secret variable in a .env file equals an expected value (for example DEBUG_MODE == "true") and return only { key, equals }. ' +
      "Comparison is exact and constant-time. Keys whose name contains SECRET are refused with SECRET_COMPARISON_DENIED to avoid acting as an oracle. " +
      "No stored value is returned; use env_get when you actually need the value of a readable key.",
    tags: ["read"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const key = normalizeKey(parsed.key);
    const file = resolveEnvPathForRead(parsed.file);
    const env = parseEnv(Deno.readTextFileSync(file.absolutePath));

    if (isSecretKey(key)) {
      throw new ToolError(
        "SECRET_COMPARISON_DENIED",
        `Variable "${key}" is secret by the naming convention (its name contains SECRET); comparison is disabled for secret keys.`,
        {
          details: { key, secret: true },
          hint:
            "Secrets cannot be compared or guessed. Use env_run to use the value without reading it.",
        },
      );
    }

    const entry = env.map.get(key);
    if (!entry) {
      throw new ToolError(
        "KEY_NOT_FOUND",
        `Variable "${key}" is not defined in "${file.relativePath}".`,
        {
          details: { key, file: file.relativePath },
          hint: "Call env_keys to list the available keys.",
        },
      );
    }

    const equals = constantTimeEqual(entry.value, parsed.expected);
    appendAudit(Deno.cwd(), {
      tool: "env_equals",
      file: file.relativePath,
      key,
      equals,
    });

    return {
      ok: true,
      file: { path: file.relativePath },
      key,
      equals,
    };
  } catch (error) {
    return toFailure(error);
  }
}
