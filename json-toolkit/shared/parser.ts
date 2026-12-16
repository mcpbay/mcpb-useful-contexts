import { JNumber, type JValue } from "./model.ts";
import { formatPointer } from "./path.ts";
import { ByteInput } from "./reader.ts";

export type TContainerKind = "object" | "array";
export type TScalarKind = "string" | "number" | "boolean" | "null";

export interface INodeStart {
  /** Start of the member: key quote for object members, value start otherwise. */
  start: number;
  /** Start of the value itself. */
  valueStart: number;
  startLine: number;
}

export interface INodeRange extends INodeStart {
  /** Offset immediately after the value. */
  end: number;
  endLine: number;
}

/**
 * Parser callbacks. `path` is a mutable stack owned by the parser: read it
 * synchronously and copy it if you need to keep it. Array indices are numbers.
 */
export interface IJsonVisitor {
  onContainerStart?(
    path: readonly (string | number)[],
    kind: TContainerKind,
    start: INodeStart,
    depth: number,
  ): void;
  onScalar?(
    path: readonly (string | number)[],
    kind: TScalarKind,
    value: JValue,
    range: INodeRange,
    depth: number,
  ): void;
  onContainerEnd?(
    path: readonly (string | number)[],
    kind: TContainerKind,
    range: INodeRange,
    childCount: number,
    lastChildEnd: number | null,
    depth: number,
  ): void;
  onComma?(
    parentPath: readonly (string | number)[],
    offset: number,
    depth: number,
  ): void;
}

export function stopParsing(): never {
  throw new StopParsing();
}

export class StopParsing extends Error {
  constructor() {
    super("Parsing stopped by visitor");
    this.name = "StopParsing";
  }
}

export interface IJsonSyntaxLocation {
  offset: number;
  line: number;
  column: number;
}

export class JsonSyntaxError extends Error {
  readonly kind = "json-syntax";
  readonly code: string;
  readonly offset: number;
  readonly line: number;
  readonly column: number;
  readonly pointer?: string;

  constructor(
    code: string,
    message: string,
    location: IJsonSyntaxLocation,
    pointer?: string,
  ) {
    super(message);
    this.name = "JsonSyntaxError";
    this.code = code;
    this.offset = location.offset;
    this.line = location.line;
    this.column = location.column;
    this.pointer = pointer;
  }
}

export interface IParseOptions {
  maxDepth?: number;
}

export interface IParseResult {
  stopped: boolean;
  root: INodeRange | null;
}

const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });
const DEFAULT_MAX_DEPTH = 512;

function hexValue(byte: number): number {
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
  if (byte >= 0x41 && byte <= 0x46) return byte - 0x41 + 10;
  if (byte >= 0x61 && byte <= 0x66) return byte - 0x61 + 10;
  return -1;
}

function decodeStringRaw(raw: Uint8Array): string {
  let out = "";
  let i = 0;
  const len = raw.length;

  while (i < len) {
    if (raw[i] !== 0x5c) {
      let j = i + 1;
      while (j < len && raw[j] !== 0x5c) j++;
      out += UTF8_FATAL.decode(raw.subarray(i, j));
      i = j;
      continue;
    }

    const escape = raw[i + 1]!;
    switch (escape) {
      case 0x22:
        out += '"';
        i += 2;
        break;
      case 0x5c:
        out += "\\";
        i += 2;
        break;
      case 0x2f:
        out += "/";
        i += 2;
        break;
      case 0x62:
        out += "\b";
        i += 2;
        break;
      case 0x66:
        out += "\f";
        i += 2;
        break;
      case 0x6e:
        out += "\n";
        i += 2;
        break;
      case 0x72:
        out += "\r";
        i += 2;
        break;
      case 0x74:
        out += "\t";
        i += 2;
        break;
      case 0x75: {
        const unit = (hexValue(raw[i + 2]!) << 12) |
          (hexValue(raw[i + 3]!) << 8) |
          (hexValue(raw[i + 4]!) << 4) |
          hexValue(raw[i + 5]!);
        i += 6;
        if (unit >= 0xd800 && unit <= 0xdbff) {
          if (
            i + 5 < len && raw[i] === 0x5c && raw[i + 1] === 0x75
          ) {
            const low = (hexValue(raw[i + 2]!) << 12) |
              (hexValue(raw[i + 3]!) << 8) |
              (hexValue(raw[i + 4]!) << 4) |
              hexValue(raw[i + 5]!);
            if (low >= 0xdc00 && low <= 0xdfff) {
              const codePoint = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
              out += String.fromCodePoint(codePoint);
              i += 6;
              break;
            }
          }
        }
        out += String.fromCharCode(unit);
        break;
      }
      default:
        throw new Error(`Invalid escape byte ${escape}`);
    }
  }

  return out;
}

class Parser {
  readonly #input: ByteInput;
  readonly #visitor: IJsonVisitor;
  readonly #maxDepth: number;
  readonly #path: (string | number)[] = [];

  constructor(input: ByteInput, visitor: IJsonVisitor, options: IParseOptions) {
    this.#input = input;
    this.#visitor = visitor;
    this.#maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  }

  #loc() {
    return {
      offset: this.#input.offset,
      line: this.#input.line,
      column: this.#input.column,
    };
  }

  #error(
    code: string,
    message: string,
    loc = this.#loc(),
    pointer?: string,
  ): never {
    throw new JsonSyntaxError(code, message, loc, pointer);
  }

  #unexpected(context: string): never {
    const byte = this.#input.peek();
    if (byte === -1) {
      this.#error("UNEXPECTED_END", `Unexpected end of JSON input while ${context}.`);
    }
    const printable = byte >= 0x20 && byte < 0x7f
      ? `'${String.fromCharCode(byte)}'`
      : `byte 0x${byte.toString(16).padStart(2, "0")}`;
    this.#error("UNEXPECTED_TOKEN", `Unexpected ${printable} while ${context}.`);
  }

  #skipWhitespace(): void {
    while (true) {
      const byte = this.#input.peek();
      if (byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09) {
        this.#input.next();
      } else {
        return;
      }
    }
  }

  #readStringRaw(): string {
    const chunks: Uint8Array[] = [];
    let current = new Uint8Array(256);
    let length = 0;

    const push = (byte: number) => {
      if (length === current.length) {
        chunks.push(current);
        current = new Uint8Array(4096);
        length = 0;
      }
      current[length++] = byte;
    };

    while (true) {
      const byte = this.#input.next();
      if (byte === -1) {
        this.#error("UNTERMINATED_STRING", "Unterminated string: missing closing double quote.");
      }
      if (byte === 0x22) break;

      if (byte === 0x5c) {
        push(byte);
        const escapeLoc = this.#loc();
        const escape = this.#input.next();
        if (escape === -1) {
          this.#error("UNTERMINATED_STRING", "Unterminated escape sequence in string.");
        }
        if (escape === 0x75) {
          push(escape);
          for (let i = 0; i < 4; i++) {
            const hex = this.#input.next();
            if (hex === -1 || hexValue(hex) < 0) {
              this.#error(
                "INVALID_ESCAPE",
                'Invalid Unicode escape: "\\u" must be followed by four hexadecimal digits.',
                escapeLoc,
              );
            }
            push(hex);
          }
        } else if (
          escape === 0x22 || escape === 0x5c || escape === 0x2f ||
          escape === 0x62 || escape === 0x66 || escape === 0x6e ||
          escape === 0x72 || escape === 0x74
        ) {
          push(escape);
        } else {
          this.#error(
            "INVALID_ESCAPE",
            `Invalid escape sequence "\\${String.fromCharCode(escape)}".`,
            escapeLoc,
          );
        }
        continue;
      }

      if (byte < 0x20) {
        this.#error(
          "UNESCAPED_CONTROL_CHARACTER",
          `Unescaped control character 0x${byte.toString(16).padStart(2, "0")} in string; escape it or remove it.`,
        );
      }
      push(byte);
    }

    if (length > 0) chunks.push(current.subarray(0, length));
    let total = 0;
    for (const chunk of chunks) total += chunk.length;
    if (chunks.length === 1) return decodeStringRaw(chunks[0]!);
    const raw = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      raw.set(chunk, offset);
      offset += chunk.length;
    }
    try {
      return decodeStringRaw(raw);
    } catch (error) {
      this.#error(
        "INVALID_UTF8",
        `String contains invalid UTF-8 or an invalid escape (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
  }

  #readLiteral(literal: "true" | "false" | "null"): null | boolean {
    const startLoc = this.#loc();
    for (const expected of literal) {
      const byte = this.#input.next();
      if (byte !== expected.charCodeAt(0)) {
        this.#error(
          "INVALID_LITERAL",
          `Invalid literal: expected "${literal}".`,
          startLoc,
        );
      }
    }
    return literal === "true" ? true : literal === "false" ? false : null;
  }

  #readNumber(): JNumber {
    const startLoc = this.#loc();
    let raw = "";

    const take = (): number => {
      const byte = this.#input.next();
      if (byte >= 0) raw += String.fromCharCode(byte);
      return byte;
    };

    if (this.#input.peek() === 0x2d) take();

    const first = this.#input.peek();
    if (first === 0x30) {
      take();
      const next = this.#input.peek();
      if (next >= 0x30 && next <= 0x39) {
        this.#error(
          "INVALID_NUMBER",
          "Invalid number: leading zeros are not allowed.",
          startLoc,
        );
      }
    } else if (first >= 0x31 && first <= 0x39) {
      while (this.#input.peek() >= 0x30 && this.#input.peek() <= 0x39) take();
    } else {
      this.#error("INVALID_NUMBER", "Invalid number: expected a digit.", startLoc);
    }

    if (this.#input.peek() === 0x2e) {
      take();
      if (!(this.#input.peek() >= 0x30 && this.#input.peek() <= 0x39)) {
        this.#error(
          "INVALID_NUMBER",
          'Invalid number: expected at least one digit after ".".',
          startLoc,
        );
      }
      while (this.#input.peek() >= 0x30 && this.#input.peek() <= 0x39) take();
    }

    const exponent = this.#input.peek();
    if (exponent === 0x65 || exponent === 0x45) {
      take();
      const sign = this.#input.peek();
      if (sign === 0x2b || sign === 0x2d) take();
      if (!(this.#input.peek() >= 0x30 && this.#input.peek() <= 0x39)) {
        this.#error(
          "INVALID_NUMBER",
          "Invalid number: expected at least one digit in the exponent.",
          startLoc,
        );
      }
      while (this.#input.peek() >= 0x30 && this.#input.peek() <= 0x39) take();
    }

    return new JNumber(raw);
  }

  #readStringValue(startLoc: IJsonSyntaxLocation): string {
    try {
      return this.#readStringRaw();
    } catch (error) {
      if (error instanceof JsonSyntaxError) throw error;
      this.#error(
        "INVALID_UTF8",
        "String contains invalid UTF-8 bytes.",
        startLoc,
      );
    }
  }

  #parseValue(
    depth: number,
    memberStart: number,
    valueStart: number,
    startLine: number,
  ): INodeRange {
    if (depth > this.#maxDepth) {
      this.#error(
        "MAX_DEPTH_EXCEEDED",
        `JSON nesting exceeds the maximum supported depth of ${this.#maxDepth}.`,
      );
    }

    const byte = this.#input.peek();
    if (byte === 0x7b) {
      return this.#parseObject(depth, memberStart, valueStart, startLine);
    }
    if (byte === 0x5b) {
      return this.#parseArray(depth, memberStart, valueStart, startLine);
    }
    if (byte === 0x22) {
      const startLoc = this.#loc();
      this.#input.next();
      const value = this.#readStringValue(startLoc);
      const range: INodeRange = {
        start: memberStart,
        valueStart,
        end: this.#input.offset,
        startLine,
        endLine: this.#input.line,
      };
      this.#visitor.onScalar?.(this.#path, "string", value, range, depth);
      return range;
    }
    if (byte === 0x2d || (byte >= 0x30 && byte <= 0x39)) {
      const value = this.#readNumber();
      const range: INodeRange = {
        start: memberStart,
        valueStart,
        end: this.#input.offset,
        startLine,
        endLine: this.#input.line,
      };
      this.#visitor.onScalar?.(this.#path, "number", value, range, depth);
      return range;
    }
    if (byte === 0x74 || byte === 0x66 || byte === 0x6e) {
      const value = this.#readLiteral(byte === 0x74 ? "true" : byte === 0x66 ? "false" : "null");
      const range: INodeRange = {
        start: memberStart,
        valueStart,
        end: this.#input.offset,
        startLine,
        endLine: this.#input.line,
      };
      this.#visitor.onScalar?.(
        this.#path,
        value === null ? "null" : "boolean",
        value,
        range,
        depth,
      );
      return range;
    }
    if (byte === 0x27) {
      this.#error(
        "UNEXPECTED_TOKEN",
        'Unexpected single quote: JSON strings must use double quotes.',
      );
    }
    this.#unexpected("parsing a value");
  }

  #parseObject(
    depth: number,
    memberStart: number,
    valueStart: number,
    startLine: number,
  ): INodeRange {
    this.#input.next(); // {
    this.#visitor.onContainerStart?.(
      this.#path,
      "object",
      { start: memberStart, valueStart, startLine },
      depth,
    );

    let count = 0;
    let lastChildEnd: number | null = null;
    let keys: Set<string> | null = null;

    this.#skipWhitespace();
    if (this.#input.peek() === 0x7d) {
      this.#input.next();
      const range: INodeRange = {
        start: memberStart,
        valueStart,
        end: this.#input.offset,
        startLine,
        endLine: this.#input.line,
      };
      this.#visitor.onContainerEnd?.(this.#path, "object", range, 0, null, depth);
      return range;
    }

    while (true) {
      this.#skipWhitespace();
      const keyLoc = this.#loc();
      if (this.#input.peek() !== 0x22) {
        this.#unexpected("parsing an object property name (expected a double-quoted string)");
      }
      const keyStart = this.#input.offset;
      const keyLine = this.#input.line;
      this.#input.next();
      const key = this.#readStringValue(keyLoc);
      const keyEnd = this.#input.offset;

      keys ??= new Set();
      if (keys.has(key)) {
        this.#error(
          "DUPLICATE_KEY",
          `Duplicate object key ${JSON.stringify(key)}. Duplicate keys make paths ambiguous.`,
          keyLoc,
          formatPointer([...this.#path, key]),
        );
      }
      keys.add(key);

      this.#skipWhitespace();
      if (this.#input.peek() !== 0x3a) {
        this.#unexpected('parsing object property (expected ":")');
      }
      this.#input.next();
      this.#skipWhitespace();
      if (this.#input.peek() === -1) {
        this.#unexpected("parsing a value");
      }

      const childValueStart = this.#input.offset;
      const childLine = this.#input.line;
      this.#path.push(key);
      const child = this.#parseValue(depth + 1, keyStart, childValueStart, childLine);
      this.#path.pop();
      void keyEnd;
      count++;
      lastChildEnd = child.end;

      this.#skipWhitespace();
      const separator = this.#input.peek();
      if (separator === 0x2c) {
        const commaOffset = this.#input.offset;
        this.#input.next();
        this.#visitor.onComma?.(this.#path, commaOffset, depth);
        this.#skipWhitespace();
        if (this.#input.peek() === 0x7d) {
          this.#error(
            "TRAILING_COMMA",
            "Trailing commas are not allowed in JSON.",
          );
        }
        continue;
      }
      if (separator === 0x7d) {
        this.#input.next();
        const range: INodeRange = {
          start: memberStart,
          valueStart,
          end: this.#input.offset,
          startLine,
          endLine: this.#input.line,
        };
        this.#visitor.onContainerEnd?.(
          this.#path,
          "object",
          range,
          count,
          lastChildEnd,
          depth,
        );
        return range;
      }
      this.#unexpected('parsing an object (expected "," or "}")');
    }
  }

  #parseArray(
    depth: number,
    memberStart: number,
    valueStart: number,
    startLine: number,
  ): INodeRange {
    this.#input.next(); // [
    this.#visitor.onContainerStart?.(
      this.#path,
      "array",
      { start: memberStart, valueStart, startLine },
      depth,
    );

    let count = 0;
    let lastChildEnd: number | null = null;

    this.#skipWhitespace();
    if (this.#input.peek() === 0x5d) {
      this.#input.next();
      const range: INodeRange = {
        start: memberStart,
        valueStart,
        end: this.#input.offset,
        startLine,
        endLine: this.#input.line,
      };
      this.#visitor.onContainerEnd?.(this.#path, "array", range, 0, null, depth);
      return range;
    }

    while (true) {
      this.#skipWhitespace();
      const childValueStart = this.#input.offset;
      const childLine = this.#input.line;
      this.#path.push(count);
      const child = this.#parseValue(depth + 1, childValueStart, childValueStart, childLine);
      this.#path.pop();
      count++;
      lastChildEnd = child.end;

      this.#skipWhitespace();
      const separator = this.#input.peek();
      if (separator === 0x2c) {
        const commaOffset = this.#input.offset;
        this.#input.next();
        this.#visitor.onComma?.(this.#path, commaOffset, depth);
        this.#skipWhitespace();
        if (this.#input.peek() === 0x5d) {
          this.#error(
            "TRAILING_COMMA",
            "Trailing commas are not allowed in JSON.",
          );
        }
        continue;
      }
      if (separator === 0x5d) {
        this.#input.next();
        const range: INodeRange = {
          start: memberStart,
          valueStart,
          end: this.#input.offset,
          startLine,
          endLine: this.#input.line,
        };
        this.#visitor.onContainerEnd?.(
          this.#path,
          "array",
          range,
          count,
          lastChildEnd,
          depth,
        );
        return range;
      }
      this.#unexpected('parsing an array (expected "," or "]")');
    }
  }

  parse(): IParseResult {
    // Optional UTF-8 BOM.
    if (this.#input.peek() === 0xef) {
      const bomLoc = this.#loc();
      this.#input.next();
      if (this.#input.next() !== 0xbb || this.#input.next() !== 0xbf) {
        this.#error("INVALID_UTF8", "Invalid UTF-8 byte order mark.", bomLoc);
      }
      this.#input.resetColumn();
    }

    this.#skipWhitespace();
    if (this.#input.peek() === -1) {
      this.#error("EMPTY_INPUT", "The input is empty; expected a JSON value.");
    }
    const startLine = this.#input.line;
    const valueStart = this.#input.offset;

    try {
      const root = this.#parseValue(0, valueStart, valueStart, startLine);
      this.#skipWhitespace();
      if (this.#input.peek() !== -1) {
        this.#error(
          "TRAILING_CONTENT",
          "Unexpected content after the root JSON value.",
        );
      }
      return { stopped: false, root };
    } catch (error) {
      if (error instanceof StopParsing) {
        return { stopped: true, root: null };
      }
      throw error;
    }
  }
}

/** Validates and dispatches parser events from an already opened byte input. */
export function parseStream(
  input: ByteInput,
  visitor: IJsonVisitor,
  options: IParseOptions = {},
): IParseResult {
  return new Parser(input, visitor, options).parse();
}

export function parseFile(
  path: string,
  visitor: IJsonVisitor,
  options: IParseOptions = {},
): IParseResult {
  const input = ByteInput.fromFile(path);
  try {
    return parseStream(input, visitor, options);
  } finally {
    input.close();
  }
}

export function parseJsonBytes(
  bytes: Uint8Array,
  visitor: IJsonVisitor,
  options: IParseOptions = {},
): IParseResult {
  return parseStream(ByteInput.fromBytes(bytes), visitor, options);
}

/** Builds a lossless in-memory tree. Intended for small inputs and conversions. */
export function parseJsonBytesToValue(
  bytes: Uint8Array,
  options: IParseOptions = {},
): JValue {
  let root: JValue = null;
  let hasRoot = false;
  const stack: (JValue[] | Map<string, JValue>)[] = [];

  const attach = (value: JValue) => {
    if (stack.length === 0) {
      if (hasRoot) throw new Error("Parser produced more than one root value.");
      root = value;
      hasRoot = true;
      return;
    }
    const parent = stack[stack.length - 1]!;
    if (Array.isArray(parent)) {
      parent.push(value);
    } else {
      // The current path's last segment is the object key; use it from events.
      parent.set(lastPathSegment!, value);
    }
  };

  let lastPathSegment: string | null = null;

  parseJsonBytes(bytes, {
    onContainerStart(path, kind) {
      lastPathSegment = path.length > 0 ? String(path[path.length - 1]) : null;
      const container: JValue[] | Map<string, JValue> = kind === "object"
        ? new Map()
        : [];
      attach(container);
      stack.push(container);
    },
    onScalar(path, _kind, value) {
      lastPathSegment = path.length > 0 ? String(path[path.length - 1]) : null;
      attach(value);
    },
    onContainerEnd() {
      stack.pop();
    },
  }, options);

  if (!hasRoot) {
    throw new Error("Parser did not produce a root value.");
  }
  return root;
}

export function parseJsonTextToValue(text: string, options: IParseOptions = {}): JValue {
  const bytes = new TextEncoder().encode(text);
  try {
    return parseJsonBytesToValue(bytes, options);
  } catch (error) {
    if (error instanceof JsonSyntaxError) {
      error.message = `${error.message} (line ${error.line}, column ${error.column})`;
    }
    throw error;
  }
}

/**
 * Loads a complete JSON file into a lossless tree. Only use this for
 * format adapters and small files; JSON tools stream instead.
 */
export function parseFileToValue(path: string, options: IParseOptions = {}): JValue {
  return parseJsonBytesToValue(Deno.readFileSync(path), options);
}
