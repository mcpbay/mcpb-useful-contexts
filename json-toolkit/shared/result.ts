/**
 * Uniform result envelope for every tool.
 *
 * Success: { ok: true, ...payload }
 * Failure: { ok: false, error: { code, message, details?, hint? } }
 */

export interface IToolFailure {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
    hint?: string;
  };
}

export interface IToolErrorOptions {
  details?: unknown;
  hint?: string;
}

export class ToolError extends Error {
  readonly code: string;
  readonly details?: unknown;
  readonly hint?: string;

  constructor(code: string, message: string, options?: IToolErrorOptions) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.details = options?.details;
    this.hint = options?.hint;
  }
}

export function fail(
  code: string,
  message: string,
  options?: IToolErrorOptions,
): IToolFailure {
  const error: IToolFailure["error"] = { code, message };
  if (options?.details !== undefined) error.details = options.details;
  if (options?.hint !== undefined) error.hint = options.hint;
  return { ok: false, error };
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

interface IJsonSyntaxLike {
  kind: "json-syntax";
  code: string;
  message: string;
  offset: number;
  line: number;
  column: number;
  pointer?: string;
}

function isJsonSyntaxLike(error: unknown): error is IJsonSyntaxLike {
  return typeof error === "object" && error !== null &&
    (error as { kind?: unknown }).kind === "json-syntax";
}

export function toFailure(error: unknown): IToolFailure {
  if (error instanceof ToolError) {
    return fail(error.code, error.message, {
      details: error.details,
      hint: error.hint,
    });
  }
  if (isJsonSyntaxLike(error)) {
    return fail("INVALID_JSON", error.message, {
      details: {
        syntaxCode: error.code,
        offset: error.offset,
        line: error.line,
        column: error.column,
        ...(error.pointer !== undefined ? { pointer: error.pointer } : {}),
      },
      hint: "Fix the JSON syntax at the reported location, or use json_validate to inspect the file without editing it.",
    });
  }
  return fail("INTERNAL_ERROR", getErrorMessage(error));
}
