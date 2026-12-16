import { z } from "zod";
import { isSecretKey } from "../shared/classify.ts";
import { parseEnv } from "../shared/envfile.ts";
import { sha256Bytes } from "../shared/files.ts";
import { resolveEnvPathForRead } from "../shared/paths.ts";
import { toFailure } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  file: z.string().optional().describe(
    'Project-relative .env file to inspect. Default ".env". Must be named .env or .env.<suffix> (for example .env.local).',
  ),
  compareTo: z.string().optional().describe(
    'Optional second .env file to compare key names against (for example ".env.example"). Reports missing, extra and empty keys without exposing values.',
  ),
});

interface IKeySummary {
  key: string;
  secret: boolean;
  state: "set" | "empty";
  lines: number[];
}

function summarize(
  text: string,
): { entries: IKeySummary[]; duplicates: string[]; map: Map<string, string> } {
  const parsed = parseEnv(text);
  const byKey = new Map<string, IKeySummary>();
  for (const entry of parsed.entries) {
    let summary = byKey.get(entry.key);
    if (!summary) {
      summary = {
        key: entry.key,
        secret: isSecretKey(entry.key),
        state: "empty",
        lines: [],
      };
      byKey.set(entry.key, summary);
    }
    summary.lines.push(entry.line);
    summary.state = entry.value.length > 0 ? "set" : "empty";
  }
  const valueMap = new Map<string, string>();
  for (const [key, entry] of parsed.map) valueMap.set(key, entry.value);
  return {
    entries: [...byKey.values()],
    duplicates: parsed.duplicates,
    map: valueMap,
  };
}

export function toolMeta() {
  return {
    name: "env_keys",
    title: "List Env Keys",
    description:
      "List the keys of a .env file with their class (secret when the name contains SECRET, otherwise readable) and state (set or empty), without returning any values. " +
      "Duplicates are reported. Optionally pass compareTo (for example .env.example) to get missing, extra and empty key names. " +
      "Also returns the file SHA-256 revision to guard later env_set calls with expectedSha256.",
    tags: ["read"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const file = resolveEnvPathForRead(parsed.file);
    const bytes = Deno.readFileSync(file.absolutePath);
    const text = new TextDecoder().decode(bytes);
    const summary = summarize(text);
    const sha256 = sha256Bytes(bytes);

    let comparison:
      | {
        reference: string;
        missing: string[];
        extra: string[];
        empty: string[];
      }
      | undefined;

    if (parsed.compareTo !== undefined) {
      const reference = resolveEnvPathForRead(parsed.compareTo);
      const refText = new TextDecoder().decode(
        Deno.readFileSync(reference.absolutePath),
      );
      const refSummary = summarize(refText);
      const targetKeys = new Set(summary.entries.map((entry) => entry.key));
      const refKeys = new Set(refSummary.entries.map((entry) => entry.key));
      comparison = {
        reference: reference.relativePath,
        missing: refSummary.entries
          .map((entry) => entry.key)
          .filter((key) => !targetKeys.has(key)),
        extra: summary.entries
          .map((entry) => entry.key)
          .filter((key) => !refKeys.has(key)),
        empty: summary.entries
          .filter((entry) => entry.state === "empty")
          .map((entry) => entry.key),
      };
    }

    return {
      ok: true,
      file: {
        path: file.relativePath,
        sha256,
      },
      count: summary.entries.length,
      keys: summary.entries,
      ...(summary.duplicates.length > 0
        ? { duplicates: summary.duplicates }
        : {}),
      ...(comparison ? { comparison } : {}),
    };
  } catch (error) {
    return toFailure(error);
  }
}
