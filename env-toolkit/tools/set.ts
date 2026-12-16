import { z } from "zod";
import { appendAudit } from "../shared/audit.ts";
import { isSecretKey } from "../shared/classify.ts";
import {
  appendAssignment,
  encodeEnvValue,
  normalizeKey,
  parseEnv,
  replaceEntryValue,
} from "../shared/envfile.ts";
import {
  assertExpectedSha256,
  normalizeExpectedSha256,
  sha256Bytes,
  sha256Text,
  writeTextAtomically,
} from "../shared/files.ts";
import { resolveEnvPathForWrite } from "../shared/paths.ts";
import { generateSecretValue } from "../shared/random.ts";
import { toFailure, ToolError } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  file: z.string().optional().describe(
    'Project-relative .env file to update. Default ".env". Must be named .env or .env.<suffix>. Created if missing (parent directory must exist).',
  ),
  key: z.string().describe(
    "Environment variable name to add or update. Names containing SECRET are treated as secret.",
  ),
  value: z.string().max(65536).optional().describe(
    "Explicit value. Allowed only for non-secret keys (names without SECRET). Secret keys must use generate: true so the value never enters the session.",
  ),
  generate: z.boolean().optional().describe(
    "Generate a cryptographically random value without revealing it. Required for secret keys; optional for non-secret keys. Cannot be combined with value.",
  ),
  length: z.number().int().min(8).max(512).optional().describe(
    "Length of the generated value. Default 32.",
  ),
  alphabet: z.enum(["base64url", "alphanumeric", "hex"]).optional().describe(
    'Alphabet for generated values: "base64url" (default), "alphanumeric" or "hex".',
  ),
  expectedSha256: z.string().optional().describe(
    "Optional SHA-256 of the current file content (from env_keys). Fails with CONTENT_HASH_MISMATCH if the file changed.",
  ),
  dryRun: z.boolean().optional().describe(
    "Validate arguments and compute the resulting SHA-256 without writing the file.",
  ),
});

export function toolMeta() {
  return {
    name: "env_set",
    title: "Add or Update Env Key",
    description:
      "Add a new key at the end of a .env file or update the value of an existing key, preserving comments, ordering, quotes of untouched keys and line endings. " +
      "Append-only by design: there is no delete operation and existing keys or comments are never removed. " +
      "Secret keys (name contains SECRET) never accept an explicit value; use generate: true (optional length/alphabet) and the response returns only key, action and length, never the value. " +
      "Non-secret keys accept value or generate: true. Supports expectedSha256 revision checks and dryRun, and writes atomically.",
    tags: ["write"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const key = normalizeKey(parsed.key);
    const secret = isSecretKey(key);
    const generate = parsed.generate === true;

    if (secret) {
      if (parsed.value !== undefined) {
        throw new ToolError(
          "SECRET_VALUE_NOT_ACCEPTED",
          `Variable "${key}" is secret by the naming convention; an explicit value is not accepted because it would enter the session.`,
          {
            hint:
              "Call env_set with generate: true (and optional length/alphabet) to create or rotate the secret without revealing it.",
          },
        );
      }
      if (!generate) {
        throw new ToolError(
          "SECRET_REQUIRES_GENERATION",
          `Variable "${key}" is secret by the naming convention and must be written with generate: true.`,
          {
            hint:
              "Use generate: true; the generated value is stored without being returned.",
          },
        );
      }
    } else {
      if (parsed.value !== undefined && generate) {
        throw new ToolError(
          "AMBIGUOUS_VALUE",
          "Provide either value or generate: true, not both.",
        );
      }
      if (parsed.value === undefined && !generate) {
        throw new ToolError(
          "MISSING_VALUE",
          "Provide a value for a non-secret key, or generate: true to generate a random value.",
        );
      }
      if (parsed.value !== undefined && parsed.value.includes("\0")) {
        throw new ToolError(
          "INVALID_VALUE",
          "The value cannot contain a null byte.",
        );
      }
    }

    const length = parsed.length ?? 32;
    const alphabet = parsed.alphabet ?? "base64url";
    const newValue = generate
      ? generateSecretValue(length, alphabet)
      : parsed.value!;
    const expected = normalizeExpectedSha256(parsed.expectedSha256);

    const file = resolveEnvPathForWrite(parsed.file);
    let oldText = "";
    let oldSha: string | null = null;
    if (file.exists) {
      const oldBytes = Deno.readFileSync(file.absolutePath);
      oldText = new TextDecoder().decode(oldBytes);
      oldSha = sha256Bytes(oldBytes);
    }
    assertExpectedSha256(oldSha, expected);

    const env = parseEnv(oldText);
    if (env.duplicates.includes(key)) {
      throw new ToolError(
        "DUPLICATE_KEY",
        `Variable "${key}" is defined more than once in "${file.relativePath}".`,
        {
          hint:
            "Resolve the duplicate manually first; env_set never removes existing lines.",
        },
      );
    }

    const existing = env.map.get(key);
    const encoded = encodeEnvValue(newValue);
    let action: "appended" | "updated";
    let newText: string;
    if (existing) {
      action = "updated";
      newText = replaceEntryValue(oldText, existing, encoded);
    } else {
      action = "appended";
      newText = appendAssignment(oldText, env.eol, key, encoded);
    }
    const newSha = sha256Text(newText);
    const changed = newText !== oldText;
    const dryRun = parsed.dryRun === true;

    const baseResult = {
      ok: true as const,
      file: {
        path: file.relativePath,
        sha256: newSha,
        previousSha256: oldSha,
      },
      key,
      secret,
      action,
      generated: generate,
      changed,
      ...(generate ? { length } : {}),
    };

    if (dryRun) {
      return { ...baseResult, dryRun: true };
    }

    const mode = file.exists ? ((file.mode ?? 0o600) & 0o777) : 0o600;
    writeTextAtomically(file.absolutePath, newText, { mode });
    appendAudit(Deno.cwd(), {
      tool: "env_set",
      file: file.relativePath,
      key,
      secret,
      action,
      generated: generate,
    });
    return { ...baseResult, dryRun: false };
  } catch (error) {
    return toFailure(error);
  }
}
