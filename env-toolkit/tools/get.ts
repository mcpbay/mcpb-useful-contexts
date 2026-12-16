import { z } from "zod";
import { isSecretKey } from "../shared/classify.ts";
import { normalizeKey, parseEnv } from "../shared/envfile.ts";
import { resolveEnvPathForRead } from "../shared/paths.ts";
import { toFailure, ToolError } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  file: z.string().optional().describe(
    'Project-relative .env file to read. Default ".env". Must be named .env or .env.<suffix>.',
  ),
  key: z.string().describe(
    "Environment variable name to read. Only non-secret keys (names without SECRET) can be read.",
  ),
});

export function toolMeta() {
  return {
    name: "env_get",
    title: "Read Public Env Value",
    description:
      "Return the value of a non-secret variable from a .env file. Keys whose name contains SECRET are refused with SECRET_VALUE_PROTECTED: " +
      "use env_run to use them without exposing the value, or env_set with generate: true to create a new one. " +
      "Read env_keys or CONCEPT first if you do not know the exact key name.",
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
        "SECRET_VALUE_PROTECTED",
        `Variable "${key}" is secret by the naming convention (its name contains SECRET) and its value cannot be returned.`,
        {
          details: { key, secret: true },
          hint:
            "Use env_run with a $KEY / ${KEY} placeholder to pass it to a command, or env_equals for non-secret keys only. To create or rotate a secret use env_set with generate: true.",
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

    return {
      ok: true,
      file: { path: file.relativePath },
      key,
      secret: false,
      state: entry.value.length > 0 ? "set" : "empty",
      value: entry.value,
    };
  } catch (error) {
    return toFailure(error);
  }
}
