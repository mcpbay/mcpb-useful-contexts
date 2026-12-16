import type { IParsedEnv } from "./envfile.ts";
import { isSecretKey } from "./classify.ts";
import { redactText, truncateUtf8 } from "./redact.ts";
import { ToolError } from "./result.ts";

/** Minimal ambient environment passed to child processes. */
const BASE_ENV_NAMES = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "windir",
  "WINDIR",
  "SystemDrive",
  "SYSTEMDRIVE",
  "COMSPEC",
  "ComSpec",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PSModulePath",
  "OS",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TERM",
];

export interface IExpansion {
  expanded: string;
  preview: string;
  usedKeys: string[];
}

/**
 * Expands `$NAME` / `${NAME}` placeholders in-process from the parsed .env
 * map. `$$` is a literal dollar sign. No shell is involved. The preview
 * replaces secret values with `[REDACTED]`.
 */
export function expandTemplate(
  template: string,
  parsed: IParsedEnv,
): IExpansion {
  let expanded = "";
  let preview = "";
  const used = new Set<string>();
  let i = 0;
  while (i < template.length) {
    const ch = template[i]!;
    if (ch !== "$") {
      expanded += ch;
      preview += ch;
      i++;
      continue;
    }
    const next = template[i + 1];
    if (next === "$") {
      expanded += "$";
      preview += "$";
      i += 2;
      continue;
    }
    let name: string | null = null;
    let end = i + 1;
    if (next === "{") {
      const close = template.indexOf("}", i + 2);
      const candidate = close === -1 ? "" : template.slice(i + 2, close);
      if (close === -1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(candidate)) {
        throw new ToolError(
          "INVALID_PLACEHOLDER",
          "Invalid placeholder. Use ${NAME} or $NAME with a valid environment variable name, or $$ for a literal dollar sign.",
        );
      }
      name = candidate;
      end = close + 1;
    } else if (next !== undefined && /[A-Za-z_]/.test(next)) {
      let j = i + 1;
      while (j < template.length && /[A-Za-z0-9_]/.test(template[j]!)) j++;
      name = template.slice(i + 1, j);
      end = j;
    }
    if (name === null) {
      expanded += "$";
      preview += "$";
      i++;
      continue;
    }
    const entry = parsed.map.get(name);
    if (!entry) {
      throw new ToolError(
        "VARIABLE_NOT_FOUND",
        `Placeholder $${name} does not match any variable in the selected .env file.`,
        { details: { variable: name } },
      );
    }
    if (entry.value.length === 0) {
      throw new ToolError(
        "VARIABLE_EMPTY",
        `Variable ${name} is defined but empty and cannot be expanded in a placeholder.`,
        { details: { variable: name } },
      );
    }
    used.add(name);
    expanded += entry.value;
    preview += isSecretKey(name) ? "[REDACTED]" : entry.value;
    i = end;
  }
  return { expanded, preview, usedKeys: [...used] };
}

/** Builds the child environment: minimal base env + all .env variables. */
export function buildChildEnv(parsed: IParsedEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of BASE_ENV_NAMES) {
    if (name in env) continue;
    try {
      const value = Deno.env.get(name);
      if (value !== undefined) env[name] = value;
    } catch {
      // Environment access not permitted; skip unavailable base variable.
    }
  }
  for (const entry of parsed.map.values()) {
    if (Deno.build.os === "windows") {
      for (const existing of Object.keys(env)) {
        if (existing.toLowerCase() === entry.key.toLowerCase()) {
          delete env[existing];
        }
      }
    }
    env[entry.key] = entry.value;
  }
  return env;
}

async function readCappedStream(
  stream: ReadableStream<Uint8Array>,
  captureLimit: number,
): Promise<{ text: string; overflow: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      total += value.length;
      if (kept < captureLimit) {
        const take = Math.min(value.length, captureLimit - kept);
        chunks.push(value.slice(0, take));
        kept += take;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(kept);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }
  return {
    text: new TextDecoder().decode(combined),
    overflow: total > captureLimit,
  };
}

export interface IRunOptions {
  cwd: string;
  relativeCwd: string;
  stdin?: string;
  timeoutMs: number;
  maxOutputBytes: number;
  secrets: readonly string[];
}

export interface IRunResult {
  exitCode: number;
  success: boolean;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
  command: string[];
  usedVariables: string[];
}

function mapSpawnError(previewProgram: string, error: unknown): ToolError {
  if (error instanceof Deno.errors.NotFound) {
    return new ToolError(
      "EXECUTABLE_NOT_FOUND",
      `Executable "${previewProgram}" was not found.`,
      {
        hint:
          "Use an executable available on PATH and allowed in the env-toolkit context.json (deno.permissions.allowedExecutables).",
      },
    );
  }
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  if (
    error instanceof Deno.errors.PermissionDenied ||
    name === "NotCapable" ||
    /requires run access|--allow-run/i.test(message)
  ) {
    return new ToolError(
      "EXECUTABLE_NOT_ALLOWED",
      `Executable "${previewProgram}" is not allowed by the context permissions.`,
      {
        hint:
          "Add it to deno.permissions.allowedExecutables in the env-toolkit context.json.",
      },
    );
  }
  return new ToolError(
    "EXECUTION_FAILED",
    `Could not start executable "${previewProgram}".`,
  );
}

/**
 * Runs argv[0] with argv.slice(1) without a shell, with the .env variables in
 * the child environment. Placeholders are expanded in-process. Output is
 * redacted before it is returned and truncated to maxOutputBytes.
 */
export async function runWithEnv(
  parsed: IParsedEnv,
  argv: readonly string[],
  options: IRunOptions,
): Promise<IRunResult> {
  if (argv.length === 0) {
    throw new ToolError(
      "INVALID_INPUT",
      "argv must contain at least the executable name.",
    );
  }
  const expandedArgs: string[] = [];
  const previewArgs: string[] = [];
  const used = new Set<string>();
  for (const arg of argv) {
    const expansion = expandTemplate(arg, parsed);
    expandedArgs.push(expansion.expanded);
    previewArgs.push(redactText(expansion.preview, options.secrets));
    for (const key of expansion.usedKeys) used.add(key);
  }
  const expandedStdin = options.stdin === undefined
    ? undefined
    : expandTemplate(options.stdin, parsed).expanded;

  const childEnv = buildChildEnv(parsed);
  const maxSecretLen = options.secrets.reduce(
    (max, s) => Math.max(max, s.length),
    0,
  );
  // Capture enough extra bytes so a secret starting before maxOutputBytes is
  // fully present when redaction runs.
  const captureLimit = options.maxOutputBytes + 2 * maxSecretLen + 128;

  let child: Deno.ChildProcess;
  try {
    const command = new Deno.Command(expandedArgs[0]!, {
      args: expandedArgs.slice(1),
      cwd: options.cwd,
      clearEnv: true,
      env: childEnv,
      stdin: expandedStdin !== undefined ? "piped" : "null",
      stdout: "piped",
      stderr: "piped",
    });
    child = command.spawn();
  } catch (error) {
    throw mapSpawnError(previewArgs[0] ?? "[REDACTED]", error);
  }

  if (expandedStdin !== undefined) {
    const stdin = expandedStdin;
    (async () => {
      try {
        const writer = child.stdin.getWriter();
        await writer.write(new TextEncoder().encode(stdin));
        await writer.close();
      } catch {
        // Child may exit early; ignore broken pipe.
      }
    })();
  }

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (options.timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Process already exited.
      }
    }, options.timeoutMs);
  }

  const started = Date.now();
  try {
    const [stdoutRes, stderrRes, status] = await Promise.all([
      readCappedStream(child.stdout, captureLimit),
      readCappedStream(child.stderr, captureLimit),
      child.status,
    ]);
    const durationMs = Date.now() - started;

    const maskedStdout = redactText(stdoutRes.text, options.secrets);
    const maskedStderr = redactText(stderrRes.text, options.secrets);
    const truncOut = truncateUtf8(maskedStdout, options.maxOutputBytes);
    const truncErr = truncateUtf8(maskedStderr, options.maxOutputBytes);

    if (timedOut) {
      throw new ToolError(
        "COMMAND_TIMEOUT",
        `Command timed out after ${options.timeoutMs} ms.`,
        {
          details: {
            timeoutMs: options.timeoutMs,
            command: previewArgs,
            cwd: options.relativeCwd,
            stdout: truncOut.text,
            stderr: truncErr.text,
          },
          hint:
            "Increase timeoutMs (within the context limit) or run a shorter command.",
        },
      );
    }

    return {
      exitCode: status.code,
      success: status.success,
      stdout: truncOut.text,
      stderr: truncErr.text,
      stdoutTruncated: stdoutRes.overflow || truncOut.truncated,
      stderrTruncated: stderrRes.overflow || truncErr.truncated,
      durationMs,
      command: previewArgs,
      usedVariables: [...used],
    };
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw mapSpawnError(previewArgs[0] ?? "[REDACTED]", error);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
