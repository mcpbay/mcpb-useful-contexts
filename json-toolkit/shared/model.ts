import { ToolError } from "./result.ts";

/** Lossless JSON number: keeps the original lexeme so untouched values are never rounded. */
export class JNumber {
  readonly raw: string;

  constructor(raw: string) {
    this.raw = raw;
  }

  valueOf(): number {
    return Number(this.raw);
  }
}

export type JObject = Map<string, JValue>;
export type JValue = null | boolean | string | JNumber | JValue[] | JObject;

export function isJObject(value: JValue): value is JObject {
  return value instanceof Map;
}

export function isJArray(value: JValue): value is JValue[] {
  return Array.isArray(value);
}

function assertValidRawNumber(raw: string): void {
  if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/.test(raw)) {
    throw new ToolError("INVALID_INPUT", `Invalid JSON number "${raw}".`);
  }
}

/**
 * Converts data received as tool arguments into the internal lossless model.
 * Numbers have already been decoded by the MCP transport at this point; use
 * valueJson when the exact original lexeme matters.
 */
export function fromJs(value: unknown, path = "$"): JValue {
  if (value === null) return null;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ToolError(
        "INVALID_INPUT",
        `${path} is not a finite JSON number.`,
      );
    }
    return new JNumber(String(value));
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => fromJs(item, `${path}[${index}]`));
  }
  if (typeof value === "object") {
    const object: JObject = new Map();
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) {
        throw new ToolError(
          "INVALID_INPUT",
          `${path}.${key} is undefined; JSON does not support undefined values.`,
        );
      }
      object.set(key, fromJs(item, `${path}.${key}`));
    }
    return object;
  }
  throw new ToolError(
    "INVALID_INPUT",
    `${path} is not a JSON value (received ${typeof value}).`,
  );
}

/** True when a number should be wrapped for output instead of becoming a JS number. */
export function needsNumberWrapper(raw: string): boolean {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return true;
  if (/^-?[0-9]+$/.test(raw)) return !Number.isSafeInteger(numeric);
  const mantissa = raw.replace(/^[+-]/, "").split(/[eE]/)[0]!;
  const significant = mantissa.replace(".", "").replace(/^0+/, "");
  return significant.length > 15;
}

export type TOutputValue =
  | null
  | boolean
  | string
  | number
  | { type: "number"; raw: string }
  | TOutputValue[]
  | { [key: string]: TOutputValue };

/** Converts an internal value into a JSON-safe value for a tool response. */
export function toOutput(value: JValue): TOutputValue {
  if (value instanceof JNumber) {
    return needsNumberWrapper(value.raw)
      ? { type: "number", raw: value.raw }
      : Number(value.raw);
  }
  if (Array.isArray(value)) return value.map(toOutput);
  if (value instanceof Map) {
    const object: { [key: string]: TOutputValue } = {};
    for (const [key, item] of value) {
      Object.defineProperty(object, key, {
        value: toOutput(item),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return object;
  }
  return value;
}

/** Converts an internal value to a plain JS value without precision wrappers. */
export function toJs(value: JValue): unknown {
  if (value instanceof JNumber) return Number(value.raw);
  if (Array.isArray(value)) return value.map(toJs);
  if (value instanceof Map) {
    const object: Record<string, unknown> = {};
    for (const [key, item] of value) {
      Object.defineProperty(object, key, {
        value: toJs(item),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return object;
  }
  return value;
}

export interface ISerializeOptions {
  pretty?: boolean;
  indentUnit?: string;
  /** Number of indentation levels before the first line of the value. */
  baseDepth?: number;
  /** Optional final newline appended after the value. */
  trailingNewline?: boolean;
}

function serializeInto(
  value: JValue,
  options: Required<Pick<ISerializeOptions, "pretty" | "indentUnit" | "baseDepth">>,
): string {
  const { pretty, indentUnit, baseDepth } = options;
  const newline = pretty ? "\n" : "";
  const colon = pretty ? ": " : ":";

  if (value instanceof JNumber) return value.raw;
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }

  const indent = (depth: number) => pretty ? indentUnit.repeat(depth) : "";

  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item) =>
      `${indent(baseDepth + 1)}${serializeInto(item, {
        pretty,
        indentUnit,
        baseDepth: baseDepth + 1,
      })}`
    );
    return `[${newline}${items.join(`,${newline}`)}${newline}${indent(baseDepth)}]`;
  }

  const entries = Array.from(value.entries());
  if (entries.length === 0) return "{}";
  const items = entries.map(([key, item]) => {
    const renderedKey = JSON.stringify(key);
    const renderedValue = serializeInto(item, {
      pretty,
      indentUnit,
      baseDepth: baseDepth + 1,
    });
    return `${indent(baseDepth + 1)}${renderedKey}${colon}${renderedValue}`;
  });
  return `{${newline}${items.join(`,${newline}`)}${newline}${indent(baseDepth)}}`;
}

export function serializeValue(value: JValue, options: ISerializeOptions = {}): string {
  const text = serializeInto(value, {
    pretty: options.pretty ?? false,
    indentUnit: options.indentUnit ?? "  ",
    baseDepth: options.baseDepth ?? 0,
  });
  return options.trailingNewline ? `${text}\n` : text;
}

/** Exact canonical decimal representation used for numeric equality. */
export function canonicalDecimal(raw: string): string {
  const match = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(raw);
  if (!match) return raw;
  const sign = match[1] === "-" ? "-" : "";
  const integer = match[2]!;
  const fraction = match[3] ?? "";
  const exponent = Number(match[4] ?? "0");
  let digits = `${integer}${fraction}`;
  let exp = exponent - fraction.length;
  digits = digits.replace(/^0+/, "");
  if (digits.length === 0) return "0";
  const trailing = /0+$/.exec(digits)?.[0].length ?? 0;
  if (trailing > 0) {
    digits = digits.slice(0, -trailing);
    exp += trailing;
  }
  return `${sign}${digits}e${exp}`;
}

export function valuesEqual(a: JValue, b: JValue): boolean {
  if (a instanceof JNumber && b instanceof JNumber) {
    return canonicalDecimal(a.raw) === canonicalDecimal(b.raw);
  }
  if (a instanceof JNumber || b instanceof JNumber) return false;
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => valuesEqual(item, b[i]!));
  }
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [key, value] of a) {
      if (!b.has(key) || !valuesEqual(value, b.get(key)!)) return false;
    }
    return true;
  }
  return false;
}

export function typeOfValue(value: JValue): "null" | "boolean" | "number" | "string" | "array" | "object" {
  if (value === null) return "null";
  if (value instanceof JNumber) return "number";
  if (Array.isArray(value)) return "array";
  if (value instanceof Map) return "object";
  if (typeof value === "boolean") return "boolean";
  return "string";
}
