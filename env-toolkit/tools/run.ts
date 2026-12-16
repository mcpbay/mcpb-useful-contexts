import { z } from "zod";
import { appendAudit } from "../shared/audit.ts";
import { collectSecretValues, redactValue } from "../shared/redact.ts";
import { parseEnv } from "../shared/envfile.ts";
import { resolveEnvPathForRead, resolveProjectDir } from "../shared/paths.ts";
import { runWithEnv } from "../shared/runner.ts";
import { toFailure, ToolError } from "../shared/result.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  file: z.string().optional().describe(
    'Project-relative .env file whose variables are loaded. Default ".env". Must be named .env or .env.<suffix>.',
  ),
  argv: z.array(z.string()).min(1).max(200).describe(
    'Command and arguments as an array (no shell). Example: ["curl", "-sS", "-H", "Authorization: Bearer $API_SECRET", "https://example.test/me"]. Placeholders $NAME or ${NAME} are expanded in-process from the selected .env; $$ is a literal "$".',
  ),
  cwd: z.string().optional().describe(
    "Project-relative working directory for the command. Default project root. Must stay inside the project.",
  ),
  stdin: z.string().optional().describe(
    "Optional standard input text. Supports the same $NAME / ${NAME} placeholders; the value is never returned.",
  ),
  timeoutMs: z.number().int().min(100).max(60000).optional().describe(
    "Command timeout in milliseconds. Default 30000, maximum 60000.",
  ),
  maxOutputBytes: z.number().int().min(256).max(262144).optional().describe(
    "Maximum stdout/stderr bytes returned for each stream after redaction. Default 65536.",
  ),
});

export function toolMeta() {
  return {
    name: "env_run",
    title: "Run Command With Env",
    description:
      "Run a command (argv array, no shell) with the selected .env variables loaded in the child process environment, so code can read them via process.env / os.environ, or pass them as $NAME / ${NAME} placeholders in argv/stdin expanded in-process. " +
      "Returns exit code, redacted stdout/stderr and a masked preview of the resolved command. Secret values (keys containing SECRET) are replaced in output by [REDACTED], including URL-encoded, JSON-escaped and base64 encodings. " +
      "The child receives a minimal base environment (PATH, TEMP, HOME, ...) plus all .env variables. " +
      "This tool can expose secrets to the command it runs, so the MCP client should require user approval for env_run calls; never write secret values to files or logs.",
    tags: ["run"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  let secrets: string[] = [];
  try {
    const parsed = parseArgs(inputSchema, args);
    const file = resolveEnvPathForRead(parsed.file);
    const env = parseEnv(Deno.readTextFileSync(file.absolutePath));
    secrets = collectSecretValues(env);
    const cwd = resolveProjectDir(parsed.cwd);
    const timeoutMs = parsed.timeoutMs ?? 30000;
    const maxOutputBytes = parsed.maxOutputBytes ?? 65536;

    try {
      const result = await runWithEnv(env, parsed.argv, {
        cwd: cwd.absolutePath,
        relativeCwd: cwd.relativePath,
        stdin: parsed.stdin,
        timeoutMs,
        maxOutputBytes,
        secrets,
      });
      appendAudit(Deno.cwd(), {
        tool: "env_run",
        file: file.relativePath,
        command: result.command,
        cwd: cwd.relativePath,
        exitCode: result.exitCode,
        success: result.success,
        durationMs: result.durationMs,
        variables: result.usedVariables,
      });
      return {
        ok: true,
        file: { path: file.relativePath },
        cwd: cwd.relativePath,
        exitCode: result.exitCode,
        success: result.success,
        stdout: result.stdout,
        stderr: result.stderr,
        stdoutTruncated: result.stdoutTruncated,
        stderrTruncated: result.stderrTruncated,
        durationMs: result.durationMs,
        command: result.command,
        usedVariables: result.usedVariables,
      };
    } catch (error) {
      appendAudit(Deno.cwd(), {
        tool: "env_run",
        file: file.relativePath,
        command: parsed.argv.map((arg) => redactValue(arg, secrets)),
        cwd: cwd.relativePath,
        error: error instanceof ToolError ? error.code : "INTERNAL_ERROR",
      });
      const failure = toFailure(error);
      return redactValue(failure, secrets);
    }
  } catch (error) {
    const failure = toFailure(error);
    return secrets.length > 0 ? redactValue(failure, secrets) : failure;
  }
}
