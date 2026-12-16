import {
  JNumber,
  type JValue,
  fromJs,
  needsNumberWrapper,
  typeOfValue,
  valuesEqual,
} from "./model.ts";
import type { TScalarKind } from "./parser.ts";
import { ToolError } from "./result.ts";

export type TJsonType = "null" | "boolean" | "number" | "string" | "array" | "object";
const JSON_TYPES: TJsonType[] = ["null", "boolean", "number", "string", "array", "object"];

export interface ICompiledWhere {
  type?: TJsonType;
  equals?: { value: JValue; caseSensitive: boolean };
  contains?: { text: string; caseSensitive: boolean };
  regex?: RegExp;
  gt?: JValue;
  gte?: JValue;
  lt?: JValue;
  lte?: JValue;
  empty?: boolean;
  hasScalarCriteria: boolean;
  hasBounds: boolean;
}

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function compileRegex(pattern: string, caseSensitive: boolean, label: string): RegExp {
  if (pattern.length > 2000) {
    throw new ToolError("INVALID_INPUT", `${label} is too long (maximum 2000 characters).`);
  }
  try {
    return new RegExp(pattern, caseSensitive ? "" : "i");
  } catch (error) {
    throw new ToolError(
      "INVALID_INPUT",
      `${label} is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function compileKeyPattern(input: unknown, caseSensitive = true): RegExp | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== "string") {
    throw new ToolError("INVALID_INPUT", "keyPattern must be a regular expression string.");
  }
  return compileRegex(input, caseSensitive, "keyPattern");
}

function compileBound(value: unknown, label: string): JValue {
  if (typeof value !== "number" && typeof value !== "string") {
    throw new ToolError("INVALID_INPUT", `where.${label} must be a number or a string.`);
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new ToolError("INVALID_INPUT", `where.${label} must be a finite number.`);
  }
  return fromJs(value);
}

/**
 * Compiles a typed value predicate:
 * { equals?, type?, contains?, regex?, gt?, gte?, lt?, lte?, empty?, caseSensitive? }
 */
export function compileWhere(
  input: unknown,
  defaultCaseSensitive = true,
): ICompiledWhere | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new ToolError("INVALID_INPUT", "where must be an object with predicate fields.");
  }
  const raw = input as Record<string, unknown>;
  const allowed = new Set([
    "equals",
    "type",
    "contains",
    "regex",
    "gt",
    "gte",
    "lt",
    "lte",
    "empty",
    "caseSensitive",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      throw new ToolError(
        "INVALID_INPUT",
        `Unknown where field "${key}". Allowed fields: ${Array.from(allowed).join(", ")}.`,
      );
    }
  }

  const caseSensitive = raw.caseSensitive === undefined ? defaultCaseSensitive : raw.caseSensitive;
  if (typeof caseSensitive !== "boolean") {
    throw new ToolError("INVALID_INPUT", "where.caseSensitive must be a boolean.");
  }

  const compiled: ICompiledWhere = { hasScalarCriteria: false, hasBounds: false };

  if (hasOwn(raw, "type")) {
    if (typeof raw.type !== "string" || !JSON_TYPES.includes(raw.type as TJsonType)) {
      throw new ToolError(
        "INVALID_INPUT",
        `where.type must be one of: ${JSON_TYPES.join(", ")}.`,
      );
    }
    compiled.type = raw.type as TJsonType;
  }
  if (hasOwn(raw, "equals")) {
    compiled.equals = { value: fromJs(raw.equals), caseSensitive };
    compiled.hasScalarCriteria = true;
  }
  if (hasOwn(raw, "contains")) {
    if (typeof raw.contains !== "string") {
      throw new ToolError("INVALID_INPUT", "where.contains must be a string.");
    }
    compiled.contains = { text: raw.contains, caseSensitive };
    compiled.hasScalarCriteria = true;
  }
  if (hasOwn(raw, "regex")) {
    if (typeof raw.regex !== "string") {
      throw new ToolError("INVALID_INPUT", "where.regex must be a string.");
    }
    compiled.regex = compileRegex(raw.regex, caseSensitive, "where.regex");
    compiled.hasScalarCriteria = true;
  }
  if (hasOwn(raw, "gt")) {
    compiled.gt = compileBound(raw.gt, "gt");
    compiled.hasScalarCriteria = true;
    compiled.hasBounds = true;
  }
  if (hasOwn(raw, "gte")) {
    compiled.gte = compileBound(raw.gte, "gte");
    compiled.hasScalarCriteria = true;
    compiled.hasBounds = true;
  }
  if (hasOwn(raw, "lt")) {
    compiled.lt = compileBound(raw.lt, "lt");
    compiled.hasScalarCriteria = true;
    compiled.hasBounds = true;
  }
  if (hasOwn(raw, "lte")) {
    compiled.lte = compileBound(raw.lte, "lte");
    compiled.hasScalarCriteria = true;
    compiled.hasBounds = true;
  }
  if (hasOwn(raw, "empty")) {
    if (typeof raw.empty !== "boolean") {
      throw new ToolError("INVALID_INPUT", "where.empty must be a boolean.");
    }
    compiled.empty = raw.empty;
    compiled.hasScalarCriteria = true;
  }

  if (compiled.type === undefined && !compiled.hasScalarCriteria) {
    throw new ToolError(
      "INVALID_INPUT",
      "where must contain at least one criterion (type, equals, contains, regex, gt, gte, lt, lte or empty).",
    );
  }
  return compiled;
}

function compareScalars(a: JValue, b: JValue): number | null {
  if (a instanceof JNumber && b instanceof JNumber) {
    const left = Number(a.raw);
    const right = Number(b.raw);
    if (Number.isNaN(left) || Number.isNaN(right)) return null;
    if (left === right) return 0;
    return left < right ? -1 : 1;
  }
  if (typeof a === "string" && typeof b === "string") {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return null;
}

/** Evaluates a predicate against a scalar value. */
export function matchScalar(
  where: ICompiledWhere | null,
  kind: TScalarKind,
  value: JValue,
): boolean {
  if (!where) return true;
  if (where.type !== undefined && where.type !== kind) return false;

  if (where.equals !== undefined) {
    if (kind === "string" && !where.equals.caseSensitive && typeof value === "string" && typeof where.equals.value === "string") {
      if (value.toLowerCase() !== where.equals.value.toLowerCase()) return false;
    } else if (!valuesEqual(value, where.equals.value)) {
      return false;
    }
  }

  if (where.contains !== undefined) {
    if (typeof value !== "string") return false;
    const haystack = where.contains.caseSensitive ? value : value.toLowerCase();
    const needle = where.contains.caseSensitive
      ? where.contains.text
      : where.contains.text.toLowerCase();
    if (!haystack.includes(needle)) return false;
  }

  if (where.regex !== undefined) {
    if (typeof value !== "string") return false;
    where.regex.lastIndex = 0;
    if (!where.regex.test(value)) return false;
  }

  const bounds: [JValue | undefined, (cmp: number) => boolean][] = [
    [where.gt, (cmp) => cmp > 0],
    [where.gte, (cmp) => cmp >= 0],
    [where.lt, (cmp) => cmp < 0],
    [where.lte, (cmp) => cmp <= 0],
  ];
  if (where.hasBounds) {
    if (kind !== "number" && kind !== "string") return false;
    for (const [bound, accepts] of bounds) {
      if (bound === undefined) continue;
      const cmp = compareScalars(value, bound);
      if (cmp === null || !accepts(cmp)) return false;
    }
  }

  if (where.empty !== undefined) {
    if (typeof value !== "string") return false;
    if ((value.length === 0) !== where.empty) return false;
  }

  return true;
}

/**
 * Containers can only be matched by `type` (evaluated at container start, so
 * results keep pre-order). Scalar criteria never match containers.
 */
export function matchContainer(
  where: ICompiledWhere | null,
  kind: "object" | "array",
): boolean {
  if (!where) return false;
  if (where.hasScalarCriteria) return false;
  return where.type === kind;
}

export function keyMatches(
  path: readonly (string | number)[],
  keyPattern: RegExp | null,
  exactKey?: string,
  caseSensitive = true,
): boolean {
  if (!keyPattern && exactKey === undefined) return true;
  const last = path[path.length - 1];
  if (path.length === 0 || typeof last !== "string") return false;
  if (exactKey !== undefined) {
    if (caseSensitive ? last !== exactKey : last.toLowerCase() !== exactKey.toLowerCase()) {
      return false;
    }
  }
  if (keyPattern) {
    keyPattern.lastIndex = 0;
    if (!keyPattern.test(last)) return false;
  }
  return true;
}

export interface IPreview {
  type: TJsonType;
  value?: unknown;
  length?: number;
  truncated?: boolean;
}

/** Bounded preview for a scalar. Containers are represented only by their type. */
export function previewScalar(
  kind: TScalarKind,
  value: JValue,
  maxStringLength: number,
): IPreview {
  if (kind === "string") {
    const text = value as string;
    if (text.length <= maxStringLength) {
      return { type: "string", value: text };
    }
    // Avoid materializing an array of every code point for very long strings.
    let total = 0;
    let endIndex = 0;
    for (const codePoint of text) {
      if (total < maxStringLength) endIndex += codePoint.length;
      total++;
    }
    if (total <= maxStringLength) return { type: "string", value: text };
    return {
      type: "string",
      value: text.slice(0, endIndex),
      length: total,
      truncated: true,
    };
  }
  if (kind === "number") {
    const number = value as JNumber;
    return {
      type: "number",
      value: needsNumberWrapper(number.raw)
        ? { type: "number", raw: number.raw }
        : Number(number.raw),
    };
  }
  return { type: kind, value: value as null | boolean };
}

export function previewContainer(kind: "object" | "array"): IPreview {
  return { type: kind };
}

export function previewFromValue(
  value: JValue,
  maxStringLength: number,
  maxKeys = 50,
): IPreview {
  const type = typeOfValue(value);
  if (type === "object") {
    const keys = Array.from((value as Map<string, JValue>).keys());
    return {
      type: "object",
      ...(keys.length > 0
        ? { value: { keys: keys.slice(0, maxKeys), ...(keys.length > maxKeys ? { keysTruncated: true } : {}) } }
        : {}),
    };
  }
  if (type === "array") {
    return { type: "array", value: { length: (value as JValue[]).length } };
  }
  return previewScalar(type as TScalarKind, value, maxStringLength);
}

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
    "Invalid or expired cursor. Omit cursor to start from the beginning.",
  );
}

export function readIntegerArg(
  value: unknown,
  label: string,
  options: { min?: number; max?: number; defaultValue: number },
): number {
  if (value === undefined || value === null) return options.defaultValue;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new ToolError("INVALID_INPUT", `${label} must be an integer.`);
  }
  if (options.min !== undefined && value < options.min) {
    throw new ToolError("INVALID_INPUT", `${label} must be at least ${options.min}.`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new ToolError("INVALID_INPUT", `${label} must be at most ${options.max}.`);
  }
  return value;
}
