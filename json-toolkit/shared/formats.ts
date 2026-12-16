import { parseAllDocuments } from "yaml";
import { SaxesParser } from "saxes";
import {
  JNumber,
  type JObject,
  type JValue,
  isJArray,
  isJObject,
  serializeValue,
  typeOfValue,
} from "./model.ts";
import { ToolError } from "./result.ts";

export interface IYamlOptions {
  multiDocument?: boolean;
}

export interface IXmlOptions {
  /** Root element name for JSON -> XML. Without it, the JSON root must have exactly one key. */
  rootName?: string;
  /** Include the XML declaration. Default true. */
  declaration?: boolean;
  /** Spaces per indentation level. Default 2; use 0 for compact output. */
  indent?: number;
}

export interface ICsvOptions {
  delimiter?: string;
  quote?: string;
  /** CSV input: first row contains headers (default true). CSV output: write header row (default true). */
  header?: boolean;
  /** CSV output: explicit column order/selection. */
  columns?: string[];
}

export const MAX_CONVERSION_INPUT_BYTES = 64 * 1024 * 1024;
export const MAX_INLINE_OUTPUT_BYTES = 1024 * 1024;

// ---------------------------------------------------------------------------
// YAML
// ---------------------------------------------------------------------------

function jsValueToJValue(value: unknown, path: string): JValue {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return new JNumber(value.toString());
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ToolError(
        "UNSUPPORTED_VALUE",
        `${path} is not a finite number and cannot be represented in JSON.`,
      );
    }
    return new JNumber(String(value));
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => jsValueToJValue(item, `${path}[${index}]`));
  }
  if (value instanceof Uint8Array) {
    throw new ToolError(
      "UNSUPPORTED_VALUE",
      `${path} is binary data, which JSON cannot represent losslessly. Convert it to a string first.`,
    );
  }
  if (typeof value === "object") {
    const map: JObject = new Map();
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) continue;
      map.set(key, jsValueToJValue(item, `${path}.${key}`));
    }
    return map;
  }
  throw new ToolError(
    "UNSUPPORTED_VALUE",
    `${path} has a YAML value of type ${typeof value}, which JSON cannot represent.`,
  );
}

/** YAML 1.2 core-schema input to a lossless JSON value. Integers keep arbitrary precision. */
export function parseYamlToJValue(text: string, options: IYamlOptions = {}): JValue {
  let docs;
  try {
    docs = parseAllDocuments(text, {
      intAsBigInt: true,
      uniqueKeys: true,
      schema: "core",
      prettyErrors: false,
    });
  } catch (error) {
    throw new ToolError(
      "INVALID_YAML",
      `Invalid YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (docs.length === 0) {
    throw new ToolError("INVALID_YAML", "The YAML input contains no document.");
  }
  for (const doc of docs) {
    if (doc.errors.length > 0) {
      const first = doc.errors[0]!;
      const line = (first as { linePos?: [{ line: number; col: number }] }).linePos?.[0];
      throw new ToolError(
        "INVALID_YAML",
        `Invalid YAML${line ? ` at line ${line.line}, column ${line.col}` : ""}: ${first.message}`,
      );
    }
  }
  if (docs.length > 1 && !options.multiDocument) {
    throw new ToolError(
      "YAML_MULTIPLE_DOCUMENTS",
      `The YAML input contains ${docs.length} documents. Set yaml.multiDocument=true to convert them as an array.`,
      { details: { documents: docs.length } },
    );
  }

  const values = docs.map((doc, index) => {
    let js: unknown;
    try {
      js = doc.toJS();
    } catch (error) {
      throw new ToolError(
        "UNSUPPORTED_VALUE",
        `YAML document ${index + 1} could not be converted to JSON values: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return jsValueToJValue(js, `Document ${index + 1}`);
  });

  if (docs.length === 1) return values[0]!;
  return values;
}

function yamlScalarText(value: JValue): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value);
  if (value instanceof JNumber) return value.raw;
  throw new ToolError("INTERNAL_ERROR", "Not a scalar YAML value.");
}

function yamlBlock(value: JValue, indent: number): string {
  const pad = " ".repeat(indent);
  if (!isJObject(value) && !isJArray(value)) return `${pad}${yamlScalarText(value)}`;
  if (isJArray(value)) {
    if (value.length === 0) return `${pad}[]`;
    const lines: string[] = [];
    for (const item of value) {
      if (!isJObject(item) && !isJArray(item)) {
        lines.push(`${pad}- ${yamlScalarText(item)}`);
      } else {
        lines.push(`${pad}-`);
        lines.push(yamlBlock(item, indent + 2));
      }
    }
    return lines.join("\n");
  }
  if (value.size === 0) return `${pad}{}`;
  const lines: string[] = [];
  for (const [key, item] of value) {
    const renderedKey = JSON.stringify(key);
    if (!isJObject(item) && !isJArray(item)) {
      lines.push(`${pad}${renderedKey}: ${yamlScalarText(item)}`);
    } else {
      lines.push(`${pad}${renderedKey}:`);
      lines.push(yamlBlock(item, indent + 2));
    }
  }
  return lines.join("\n");
}

/**
 * Emits YAML 1.2 block style for JSON-compatible values. All object keys and
 * string values are double-quoted with JSON escapes, and numbers are emitted
 * with their original lexeme, so the output is unambiguous and lossless.
 */
export function emitYaml(value: JValue): string {
  return `${yamlBlock(value, 0)}\n`;
}

// ---------------------------------------------------------------------------
// XML
// ---------------------------------------------------------------------------

interface IXmlElement {
  name: string;
  attributes: Map<string, string>;
  children: IXmlElement[];
  textParts: string[];
}

function xmlNameIsValid(name: string): boolean {
  return /^[\p{L}_][\p{L}\p{N}_.:-]*$/u.test(name);
}

function assertXmlName(name: string, role: string): void {
  if (!xmlNameIsValid(name)) {
    throw new ToolError(
      "INVALID_XML_NAME",
      `"${name}" is not a valid XML ${role} name. Names must start with a letter or underscore and contain only letters, digits, "_", "-", "." or ":".`,
      { details: { name, role } },
    );
  }
}

function xmlEscapeText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function xmlEscapeAttribute(text: string): string {
  return xmlEscapeText(text)
    .replaceAll('"', "&quot;")
    .replaceAll("\t", "&#9;")
    .replaceAll("\n", "&#10;")
    .replaceAll("\r", "&#13;");
}

/**
 * Canonical XML input mapping:
 * - attributes become "@name" string keys
 * - child elements with the same name become an array
 * - text-only elements become strings
 * - elements with attributes/children store their text under "#text"
 * - the single root element is wrapped as { "<rootName>": value }
 * Comments and processing instructions are ignored. DOCTYPE and mixed content
 * (non-whitespace text plus child elements) are rejected.
 */
export function parseXmlToJValue(text: string): JValue {
  const stack: IXmlElement[] = [];
  let root: IXmlElement | null = null;
  let xmlError: Error | null = null;
  let unsupported: string | null = null;

  const parser = new SaxesParser({ xmlns: false });
  parser.on("error", (error) => {
    if (!xmlError) xmlError = error;
  });
  parser.on("doctype", () => {
    unsupported ??= "DOCTYPE declarations are not supported (DTD/entity expansion is disabled).";
  });
  parser.on("opentag", (node) => {
    const element: IXmlElement = {
      name: node.name,
      attributes: new Map(Object.entries(node.attributes as Record<string, string>)),
      children: [],
      textParts: [],
    };
    if (stack.length === 0) {
      if (root) {
        unsupported ??= "XML input has more than one root element.";
      } else {
        root = element;
      }
    } else {
      stack[stack.length - 1]!.children.push(element);
    }
    stack.push(element);
  });
  parser.on("text", (value) => {
    if (stack.length > 0) {
      stack[stack.length - 1]!.textParts.push(value);
    } else if (value.trim().length > 0) {
      unsupported ??= "XML input contains non-whitespace text outside the root element.";
    }
  });
  parser.on("closetag", () => {
    stack.pop();
  });

  try {
    parser.write(text).close();
  } catch (error) {
    if (!xmlError) xmlError = error instanceof Error ? error : new Error(String(error));
  }
  if (unsupported) {
    throw new ToolError("UNSUPPORTED_XML", unsupported);
  }
  if (xmlError) {
    throw new ToolError("INVALID_XML", `Invalid XML: ${xmlError.message}`);
  }
  const rootElement = root as IXmlElement | null;
  if (!rootElement) {
    throw new ToolError("INVALID_XML", "The XML input does not contain a root element.");
  }

  const convert = (element: IXmlElement, path: string): JValue => {
    const attrs = element.attributes;
    const rawText = element.textParts.join("");
    if (element.children.length === 0 && attrs.size === 0) {
      return rawText;
    }
    if (element.children.length > 0 && rawText.trim().length > 0) {
      throw new ToolError(
        "UNSUPPORTED_XML_MIXED_CONTENT",
        `Element <${element.name}> at ${path} mixes text and child elements, which the canonical JSON mapping cannot represent without losing order.`,
        { details: { element: element.name, path } },
      );
    }
    const map: JObject = new Map();
    for (const [name, value] of attrs) {
      map.set(`@${name}`, value);
    }
    if (element.children.length === 0) {
      if (rawText.length > 0) map.set("#text", rawText);
      return map;
    }
    for (const child of element.children) {
      const childValue = convert(child, `${path}/${child.name}`);
      if (map.has(child.name)) {
        const existing = map.get(child.name)!;
        if (Array.isArray(existing)) existing.push(childValue);
        else map.set(child.name, [existing, childValue]);
      } else {
        map.set(child.name, childValue);
      }
    }
    return map;
  };

  const result: JObject = new Map();
  result.set(rootElement.name, convert(rootElement, `/${rootElement.name}`));
  return result;
}

function xmlAttrValue(value: JValue): string {
  if (value === null) {
    throw new ToolError("UNSUPPORTED_VALUE", "XML attributes cannot be null.");
  }
  if (!isJObject(value) && !isJArray(value)) return scalarToXmlText(value);
  throw new ToolError(
    "UNSUPPORTED_VALUE",
    "XML attributes must be scalar values (string, number or boolean).",
  );
}

function scalarToXmlText(value: JValue): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof JNumber) return value.raw;
  throw new ToolError("UNSUPPORTED_VALUE", "Expected a scalar XML value.");
}

function renderXmlElement(
  name: string,
  value: JValue,
  level: number,
  indentUnit: string,
): string[] {
  assertXmlName(name, "element");
  const pad = indentUnit.repeat(level);
  if (!isJObject(value) && !isJArray(value)) {
    if (value === null) return [`${pad}<${name}/>`];
    const text = scalarToXmlText(value);
    if (text.length === 0) return [`${pad}<${name}></${name}>`];
    return [`${pad}<${name}>${xmlEscapeText(text)}</${name}>`];
  }
  if (isJArray(value)) {
    throw new ToolError(
      "XML_ROOT_MULTIPLE_ELEMENTS",
      `An array cannot be used directly as the content of <${name}>; arrays map to repeated sibling elements. Wrap it in an object key.`,
    );
  }

  // Object: attributes, optional #text, and child elements.
  const attributes: string[] = [];
  let text: string | null = null;
  const childLines: string[] = [];

  for (const [key, item] of value) {
    if (key.startsWith("@")) {
      const attrName = key.slice(1);
      assertXmlName(attrName, "attribute");
      attributes.push(` ${attrName}="${xmlEscapeAttribute(xmlAttrValue(item))}"`);
      continue;
    }
    if (key === "#text") {
      if (isJObject(item) || isJArray(item)) {
        throw new ToolError("UNSUPPORTED_VALUE", `"#text" in <${name}> must be a scalar value.`);
      }
      text = scalarToXmlText(item);
      continue;
    }
    if (key.startsWith("#")) {
      throw new ToolError(
        "INVALID_XML_KEY",
        `Unknown special key "${key}" in <${name}>. Only "#text" is supported.`,
      );
    }
    assertXmlName(key, "element");
    if (isJArray(item)) {
      for (const child of item) {
        childLines.push(...renderXmlElement(key, child, level + 1, indentUnit));
      }
    } else {
      childLines.push(...renderXmlElement(key, item, level + 1, indentUnit));
    }
  }

  const attrText = attributes.join("");
  if (text !== null && childLines.length > 0 && text.trim().length > 0) {
    throw new ToolError(
      "UNSUPPORTED_XML_MIXED_CONTENT",
      `<${name}> would contain both text ("#text") and child elements. XML mixed content is not supported by the canonical mapping.`,
      { details: { element: name } },
    );
  }
  if (childLines.length === 0) {
    if (text !== null && text.length > 0) {
      return [`${pad}<${name}${attrText}>${xmlEscapeText(text)}</${name}>`];
    }
    return [`${pad}<${name}${attrText}/>`];
  }
  return [
    `${pad}<${name}${attrText}>`,
    ...childLines,
    `${pad}</${name}>`,
  ];
}

/**
 * Canonical JSON -> XML. Without rootName the JSON root must be an object with
 * exactly one key, which becomes the root element name.
 */
export function emitXml(value: JValue, options: IXmlOptions = {}): string {
  let rootName: string;
  let rootValue: JValue;

  if (options.rootName !== undefined) {
    if (typeof options.rootName !== "string") {
      throw new ToolError("INVALID_INPUT", "xml.rootName must be a non-empty string.");
    }
    rootName = options.rootName;
    rootValue = value;
  } else {
    if (!isJObject(value) || value.size !== 1) {
      throw new ToolError(
        "XML_ROOT_REQUIRED",
        'JSON -> XML needs a single root element. Provide an object with exactly one top-level key (for example {"catalog": {...}}), or set xml.rootName and pass the root element content directly.',
        { hint: 'The canonical XML -> JSON mapping produces {"rootName": value}; round-tripping needs no options.' },
      );
    }
    const first = value.entries().next().value as [string, JValue];
    rootName = first[0];
    rootValue = first[1];
  }

  if (isJArray(rootValue)) {
    throw new ToolError(
      "XML_ROOT_MULTIPLE_ELEMENTS",
      "The XML root element must be a single element, not an array. Arrays are only valid for repeated child elements.",
    );
  }
  const indent = options.indent ?? 2;
  if (!Number.isInteger(indent) || indent < 0 || indent > 8) {
    throw new ToolError("INVALID_INPUT", "xml.indent must be an integer between 0 and 8.");
  }
  const lines = renderXmlElement(rootName, rootValue, 0, " ".repeat(indent));
  const declaration = options.declaration ?? true;
  const body = lines.join(indent === 0 ? "" : "\n");
  return `${declaration ? '<?xml version="1.0" encoding="UTF-8"?>\n' : ""}${body}\n`;
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

function csvSettings(options: ICsvOptions): { delimiter: string; quote: string } {
  const delimiter = options.delimiter ?? ",";
  const quote = options.quote ?? '"';
  if (typeof delimiter !== "string" || delimiter.length !== 1 || delimiter === "\r" || delimiter === "\n") {
    throw new ToolError("INVALID_INPUT", "csv.delimiter must be a single non-newline character.");
  }
  if (typeof quote !== "string" || quote.length !== 1 || quote === "\r" || quote === "\n") {
    throw new ToolError("INVALID_INPUT", "csv.quote must be a single non-newline character.");
  }
  if (delimiter === quote) {
    throw new ToolError("INVALID_INPUT", "csv.delimiter and csv.quote must be different characters.");
  }
  return { delimiter, quote };
}

function parseCsvRows(text: string, delimiter: string, quote: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let rowHasContent = false;
  let line = 1;
  let column = 0;
  let i = 0;

  const endRow = () => {
    if (rowHasContent || field.length > 0 || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    row = [];
    field = "";
    rowHasContent = false;
  };

  while (i < text.length) {
    const char = text[i]!;
    column++;
    if (inQuotes) {
      if (char === quote) {
        if (text[i + 1] === quote) {
          field += quote;
          i += 2;
          column++;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        if (char === "\n") {
          line++;
          column = 0;
        }
        field += char;
        i++;
      }
      continue;
    }
    if (char === quote) {
      if (field.length !== 0) {
        throw new ToolError(
          "INVALID_CSV",
          `Unexpected quote inside an unquoted CSV field at line ${line}, column ${column}.`,
        );
      }
      inQuotes = true;
      rowHasContent = true;
      i++;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
      rowHasContent = true;
      i++;
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[i + 1] === "\n") i += 2;
      else i++;
      endRow();
      line++;
      column = 0;
    } else {
      field += char;
      rowHasContent = true;
      i++;
    }
  }
  if (inQuotes) {
    throw new ToolError("INVALID_CSV", "Unterminated quoted CSV field.");
  }
  endRow();
  return rows;
}

/** CSV input mapping. With header=true (default) rows become objects of strings; with header=false, arrays of strings. */
export function parseCsvToJValue(text: string, options: ICsvOptions = {}): JValue {
  const { delimiter, quote } = csvSettings(options);
  const header = options.header ?? true;
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = parseCsvRows(input, delimiter, quote);
  if (rows.length === 0) return [];
  if (!header) {
    return rows.map((row) => row.map((cell) => cell as JValue));
  }
  const headers = rows[0]!;
  const seen = new Set<string>();
  headers.forEach((name, index) => {
    if (name.length === 0) {
      throw new ToolError(
        "INVALID_CSV",
        `CSV header at column ${index + 1} is empty. Provide a name for every column.`,
      );
    }
    if (seen.has(name)) {
      throw new ToolError(
        "INVALID_CSV",
        `Duplicate CSV header "${name}". Header names must be unique and non-empty.`,
      );
    }
    seen.add(name);
  });
  const records: JValue[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!;
    if (row.length > headers.length) {
      throw new ToolError(
        "INVALID_CSV",
        `CSV row ${r + 1} has ${row.length} fields but the header has ${headers.length}.`,
      );
    }
    const record: JObject = new Map();
    for (let c = 0; c < headers.length; c++) {
      record.set(headers[c]!, row[c] ?? "");
    }
    records.push(record);
  }
  return records;
}

function csvEscape(cell: string, delimiter: string, quote: string): string {
  if (cell.includes(delimiter) || cell.includes(quote) || cell.includes("\n") || cell.includes("\r")) {
    return `${quote}${cell.replaceAll(quote, quote + quote)}${quote}`;
  }
  return cell;
}

function csvCell(value: JValue | undefined): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof JNumber) return value.raw;
  return serializeValue(value);
}

/** JSON -> CSV. The root must be an array of objects; nested values become compact JSON strings. */
export function emitCsv(value: JValue, options: ICsvOptions = {}): { text: string; nestedCells: boolean } {
  const { delimiter, quote } = csvSettings(options);
  const writeHeader = options.header ?? true;
  if (!isJArray(value)) {
    throw new ToolError(
      "CSV_SHAPE_ERROR",
      `CSV output requires the JSON root to be an array of objects; received ${typeOfValue(value)}.`,
      { hint: "Convert an array such as [{...}, {...}], or select/wrap the tabular data before converting." },
    );
  }

  // Every item must be an object, including when explicit columns are given.
  for (let i = 0; i < value.length; i++) {
    const record = value[i]!;
    if (!isJObject(record)) {
      throw new ToolError(
        "CSV_SHAPE_ERROR",
        `CSV output requires every array item to be an object; item ${i} is ${typeOfValue(record)}.`,
        { details: { index: i, actualType: typeOfValue(record) } },
      );
    }
  }

  let columns: string[];
  if (options.columns !== undefined) {
    if (!Array.isArray(options.columns) || options.columns.some((c) => typeof c !== "string" || c.length === 0)) {
      throw new ToolError("INVALID_INPUT", "csv.columns must be an array of non-empty strings.");
    }
    columns = [...options.columns];
  } else {
    const seen = new Set<string>();
    columns = [];
    for (const record of value) {
      for (const key of (record as JObject).keys()) {
        if (!seen.has(key)) {
          seen.add(key);
          columns.push(key);
        }
      }
    }
  }
  const columnSet = new Set<string>();
  for (const column of columns) {
    if (columnSet.has(column)) {
      throw new ToolError("INVALID_INPUT", `csv.columns contains duplicate column "${column}".`);
    }
    columnSet.add(column);
  }

  if (columns.length === 0) {
    return { text: "", nestedCells: false };
  }

  const lines: string[] = [];
  if (writeHeader) {
    lines.push(columns.map((column) => csvEscape(column, delimiter, quote)).join(delimiter));
  }
  let nestedCells = false;
  for (const record of value) {
    const object = record as JObject;
    const cells: string[] = [];
    for (const column of columns) {
      const item = object.get(column);
      if (item !== undefined && (isJObject(item) || isJArray(item))) nestedCells = true;
      cells.push(csvEscape(csvCell(item), delimiter, quote));
    }
    lines.push(cells.join(delimiter));
  }
  return { text: lines.length > 0 ? `${lines.join("\r\n")}\r\n` : "", nestedCells };
}
