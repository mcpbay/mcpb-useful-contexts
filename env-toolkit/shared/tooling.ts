import type { ZodType } from "zod";
import { ToolError } from "./result.ts";

function formatZodIssue(issue: {
  path: PropertyKey[];
  message: string;
}): string {
  const path = issue.path.length > 0
    ? issue.path.map(String).join(".")
    : "(root)";
  return `${path}: ${issue.message}`;
}

/** Validates tool arguments against the same schema advertised in toolMeta. */
export function parseArgs<T>(schema: ZodType<T>, args: unknown): T {
  const result = schema.safeParse(args ?? {});
  if (!result.success) {
    const issues = result.error.issues.map(formatZodIssue);
    throw new ToolError(
      "INVALID_INPUT",
      `Invalid arguments: ${issues.slice(0, 8).join("; ")}${
        issues.length > 8 ? "; ..." : ""
      }`,
    );
  }
  return result.data;
}

export function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}
