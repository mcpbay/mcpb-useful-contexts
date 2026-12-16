import { isSecretKey } from "./classify.ts";
import type { IParsedEnv } from "./envfile.ts";

export const REDACTED = "[REDACTED]";

/** All non-empty values of secret keys (including overridden duplicates). */
export function collectSecretValues(parsed: IParsedEnv): string[] {
  const values = new Set<string>();
  for (const entry of parsed.entries) {
    if (isSecretKey(entry.key) && entry.value.length > 0) {
      values.add(entry.value);
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBinary(bytes: Uint8Array): string {
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

function binaryToBytes(binary: string): Uint8Array {
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function base64Encode(text: string): string {
  return btoa(bytesToBinary(encoder.encode(text)));
}

function base64DecodeToken(token: string): Uint8Array | null {
  let normalized = token.replaceAll("-", "+").replaceAll("_", "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return null;
  if (normalized.length % 4 === 1) return null;
  const pad = normalized.length % 4;
  if (pad !== 0) normalized += "=".repeat(4 - pad);
  try {
    return binaryToBytes(atob(normalized));
  } catch {
    return null;
  }
}

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function variantSet(secrets: readonly string[]): string[] {
  const variants = new Set<string>();
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    const base64 = base64Encode(secret);
    const urlEncoded = encodeURIComponent(secret);
    const jsonEscaped = JSON.stringify(secret).slice(1, -1);
    const candidates = [
      secret,
      urlEncoded,
      urlEncoded !== secret ? encodeURIComponent(urlEncoded) : "",
      jsonEscaped,
      base64,
      base64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""),
    ];
    for (const candidate of candidates) {
      if (candidate.length > 0) variants.add(candidate);
    }
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

const BASE64_TOKEN = /[A-Za-z0-9+/_-]{8,}={0,2}/g;

/**
 * Redacts every secret value and common encodings from text:
 * literal value, URL-encoded (once and twice), JSON-escaped, base64 (standard
 * and URL-safe), and base64 tokens whose decoded bytes contain the secret
 * (for example `Authorization: Basic base64("user:secret")`).
 *
 * This covers accidental leaks in logs, errors and HTTP responses. It cannot
 * cover arbitrary transformations (hashing, hex, compression, encryption) or
 * prevent a deliberately malicious command from sending the secret elsewhere.
 */
export function redactText(text: string, secrets: readonly string[]): string {
  if (!text || secrets.length === 0) return text;
  let result = text;
  const secretBytes = secrets
    .filter((s) => s.length > 0)
    .map((s) => encoder.encode(s));
  // Whole-token base64 pass first so strings like base64("user:secret")
  // are replaced completely instead of leaving the encoded user prefix.
  if (secretBytes.length > 0) {
    result = result.replace(BASE64_TOKEN, (token) => {
      const bytes = base64DecodeToken(token);
      if (!bytes) return token;
      for (const needle of secretBytes) {
        if (containsBytes(bytes, needle)) return REDACTED;
      }
      return token;
    });
  }
  for (const variant of variantSet(secrets)) {
    if (result.includes(variant)) {
      result = result.split(variant).join(REDACTED);
    }
  }
  return result;
}

/** Recursively redacts all string leaves of a JSON-like value. */
export function redactValue<T>(value: T, secrets: readonly string[]): T {
  if (typeof value === "string") return redactText(value, secrets) as T;
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, secrets)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (
      const [key, child] of Object.entries(value as Record<string, unknown>)
    ) {
      out[key] = redactValue(child, secrets);
    }
    return out as T;
  }
  return value;
}

/** Truncates text to a maximum number of UTF-8 bytes. */
export function truncateUtf8(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return { text, truncated: false };
  if (maxBytes <= 0) return { text: "", truncated: true };
  const sliced = bytes.subarray(0, maxBytes);
  // Decode ignoring a possibly split trailing multibyte sequence.
  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(sliced, {
    stream: true,
  });
  return { text: decoded, truncated: true };
}

export function decodeUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}
