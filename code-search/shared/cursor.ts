import { ToolError } from "./result.ts";

export function encodeCursor(skip: number): string {
  return btoa(JSON.stringify({ v: 1, skip }));
}

export function decodeCursor(cursor: unknown): number {
  if (cursor === undefined || cursor === null || cursor === "") return 0;
  if (typeof cursor !== "string") {
    throw new ToolError("INVALID_CURSOR", "cursor must be an opaque string returned by a previous call.");
  }
  try {
    const parsed = JSON.parse(atob(cursor));
    if (
      parsed && typeof parsed === "object" && parsed.v === 1 &&
      Number.isInteger(parsed.skip) && parsed.skip >= 0
    ) {
      return parsed.skip;
    }
  } catch {
    // fall through
  }
  throw new ToolError(
    "INVALID_CURSOR",
    "cursor is not a valid cursor returned by this tool.",
    { hint: "Omit cursor to start from the first match." },
  );
}
