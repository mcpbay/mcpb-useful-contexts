import { ToolError } from "./result.ts";

export type TSecretAlphabet = "base64url" | "alphanumeric" | "hex";

const ALPHABETS: Record<TSecretAlphabet, string> = {
  base64url: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_",
  alphanumeric:
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
  hex: "0123456789abcdef",
};

/** Generates a cryptographically random string using rejection sampling. */
export function generateSecretValue(
  length: number,
  alphabetName: TSecretAlphabet,
): string {
  const alphabet = ALPHABETS[alphabetName];
  if (!alphabet) {
    throw new ToolError(
      "INVALID_INPUT",
      `Unsupported alphabet "${alphabetName}".`,
    );
  }
  if (!Number.isInteger(length) || length < 1) {
    throw new ToolError(
      "INVALID_INPUT",
      "Generated value length must be a positive integer.",
    );
  }
  const max = 256 - (256 % alphabet.length);
  let out = "";
  while (out.length < length) {
    const bytes = crypto.getRandomValues(
      new Uint8Array(Math.max(16, (length - out.length) * 2)),
    );
    for (const byte of bytes) {
      if (byte >= max) continue;
      out += alphabet[byte % alphabet.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/** Constant-time comparison of two strings (UTF-8 bytes), without early exit. */
export function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  const max = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < max; i++) {
    const l = i < left.length ? left[i]! : 0;
    const r = i < right.length ? right[i]! : 0;
    diff |= l ^ r;
  }
  return diff === 0;
}
