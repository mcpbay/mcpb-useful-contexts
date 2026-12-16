import { ToolError, getErrorMessage } from "./result.ts";

export interface IGitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  success: boolean;
}

export interface IRunGitOptions {
  allowFailure?: boolean;
  cwd?: string;
}

function clip(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export function cleanStderr(stderr: string): string {
  return normalizeNewlines(stderr).trim();
}

function firstLine(text: string): string {
  const trimmed = text.trim();
  const index = trimmed.indexOf("\n");
  return index === -1 ? trimmed : trimmed.slice(0, index).trim();
}

function describeArgs(args: readonly string[]): string {
  return `git ${args.join(" ")}`;
}

export function mapGitFailure(args: readonly string[], result: IGitResult): ToolError {
  const stderr = cleanStderr(result.stderr);
  const lower = stderr.toLowerCase();
  const details = {
    command: describeArgs(args),
    exitCode: result.exitCode,
    stderr: clip(stderr, 2000),
  };

  if (lower.includes("not a git repository")) {
    return new ToolError(
      "NOT_A_GIT_REPO",
      "The current project directory is not inside a git repository.",
      {
        details,
        hint: "Run git-toolkit tools inside a project that is a git working tree.",
      },
    );
  }
  if (
    lower.includes("not a git command") ||
    lower.includes("is not a git command")
  ) {
    return new ToolError(
      "GIT_NOT_SUPPORTED",
      `Installed git does not support this operation: ${firstLine(stderr)}`,
      { details, hint: "Upgrade git to a recent version (2.23 or newer recommended)." },
    );
  }
  if (
    lower.includes("unknown revision") ||
    lower.includes("bad revision") ||
    lower.includes("ambiguous argument") ||
    lower.includes("not a valid object name") ||
    lower.includes("needed a single revision") ||
    lower.includes("malformed object name") ||
    lower.includes("bad object")
  ) {
    return new ToolError(
      "REF_NOT_FOUND",
      `Git reference could not be resolved: ${firstLine(stderr) || "unknown reference"}`,
      {
        details,
        hint: "Check the ref name (for example HEAD, a branch, tag, commit hash or HEAD~1) with git_log.",
      },
    );
  }
  if (
    lower.includes("did not match any files") ||
    lower.includes("pathspec") ||
    lower.includes("no such path") ||
    lower.includes("does not exist in")
  ) {
    return new ToolError(
      "PATH_NOT_FOUND",
      `Git path could not be matched: ${firstLine(stderr) || "path not found"}`,
      {
        details,
        hint: "Use project-relative paths to files tracked by git or present in the working tree.",
      },
    );
  }
  return new ToolError(
    "GIT_ERROR",
    `git failed: ${firstLine(stderr) || `exit code ${result.exitCode}`}`,
    { details },
  );
}

/** Runs git with safe global options and captured stdout/stderr. */
export async function runGit(
  args: readonly string[],
  options: IRunGitOptions = {},
): Promise<IGitResult> {
  const cwd = options.cwd ?? Deno.cwd();
  let output: Deno.CommandOutput;
  try {
    const command = new Deno.Command("git", {
      args: ["--no-optional-locks", "-c", "core.quotepath=false", ...args],
      cwd,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    });
    output = await command.output();
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new ToolError(
        "GIT_NOT_AVAILABLE",
        "The git executable was not found.",
        { hint: "Install git and ensure it is available on PATH." },
      );
    }
    if (error instanceof Deno.errors.PermissionDenied) {
      throw new ToolError(
        "GIT_NOT_AVAILABLE",
        "Permission to run git was denied.",
        { hint: "The context must allow the git executable (allowedExecutables)." },
      );
    }
    throw new ToolError("GIT_ERROR", `Could not run git: ${getErrorMessage(error)}`);
  }

  const decoder = new TextDecoder();
  const result: IGitResult = {
    stdout: decoder.decode(output.stdout),
    stderr: decoder.decode(output.stderr),
    exitCode: output.code,
    success: output.success,
  };
  if (!result.success && !options.allowFailure) {
    throw mapGitFailure(args, result);
  }
  return result;
}

/** Ensures the current directory is inside a git working tree. */
export async function ensureGitRepo(cwd: string = Deno.cwd()): Promise<void> {
  const result = await runGit(["rev-parse", "--is-inside-work-tree"], {
    allowFailure: true,
    cwd,
  });
  if (!result.success) {
    throw mapGitFailure(["rev-parse", "--is-inside-work-tree"], result);
  }
  if (result.stdout.trim() !== "true") {
    throw new ToolError(
      "NOT_A_WORK_TREE",
      "The git repository is bare or does not have a working tree.",
      { hint: "Use a normal git working tree." },
    );
  }
}

/** Rejects refs that could be interpreted as options or contain whitespace/control bytes. */
export function assertSafeRef(
  input: unknown,
  label = "ref",
  options: { allowEmpty?: boolean } = {},
): string {
  if (input === undefined || input === null) {
    if (options.allowEmpty) return "";
  }
  if (typeof input !== "string") {
    throw new ToolError("INVALID_INPUT", `${label} must be a string.`);
  }
  const value = input.trim();
  if (value.length === 0) {
    throw new ToolError("INVALID_INPUT", `${label} must not be empty.`);
  }
  if (value.length > 500) {
    throw new ToolError("INVALID_INPUT", `${label} is too long (maximum 500 characters).`);
  }
  if (value.startsWith("-")) {
    throw new ToolError(
      "INVALID_INPUT",
      `${label} "${input}" must not start with "-".`,
      { hint: "Pass a git revision such as HEAD, main, a commit hash, HEAD~1 or a range like main..HEAD." },
    );
  }
  if (/[\s\0]/.test(value)) {
    throw new ToolError(
      "INVALID_INPUT",
      `${label} must not contain whitespace or null bytes.`,
    );
  }
  return value;
}

/** Resolves a revision expression to a full commit hash. */
export async function resolveCommit(
  ref: string,
  cwd: string = Deno.cwd(),
): Promise<string> {
  const result = await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    allowFailure: true,
    cwd,
  });
  if (!result.success || result.stdout.trim().length === 0) {
    throw new ToolError(
      "REF_NOT_FOUND",
      `Ref "${ref}" does not resolve to a commit.`,
      {
        details: { ref, stderr: clip(cleanStderr(result.stderr), 1000) },
        hint: "Use a commit hash, branch, tag or revision like HEAD, HEAD~1. Use git_log to list recent commits.",
      },
    );
  }
  return result.stdout.trim();
}

export async function resolveHead(
  cwd: string = Deno.cwd(),
): Promise<string | null> {
  const result = await runGit(["rev-parse", "--verify", "--quiet", "HEAD"], {
    allowFailure: true,
    cwd,
  });
  if (!result.success) return null;
  const value = result.stdout.trim();
  return value.length > 0 ? value : null;
}

export async function currentBranch(
  cwd: string = Deno.cwd(),
): Promise<string | null> {
  const symbolic = await runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], {
    allowFailure: true,
    cwd,
  });
  if (symbolic.success) {
    const name = symbolic.stdout.trim();
    return name.length > 0 ? name : null;
  }
  const head = await runGit(["rev-parse", "--short", "HEAD"], {
    allowFailure: true,
    cwd,
  });
  if (head.success) {
    const short = head.stdout.trim();
    return short.length > 0 ? short : null;
  }
  return null;
}
