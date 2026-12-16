import { z } from "zod";
import {
  fileExists,
  formatFromPath,
  normalizeFormat,
  resolveExistingFile,
  resolveTargetFile,
  type TDataFormat,
  writeAtomically,
} from "../shared/files.ts";
import {
  MAX_CONVERSION_INPUT_BYTES,
  MAX_INLINE_OUTPUT_BYTES,
  emitCsv,
  emitXml,
  emitYaml,
  parseCsvToJValue,
  parseXmlToJValue,
  parseYamlToJValue,
} from "../shared/formats.ts";
import {
  type JValue,
  fromJs,
  serializeValue,
} from "../shared/model.ts";
import {
  parseFileToValue,
  parseJsonTextToValue,
} from "../shared/parser.ts";
import { ToolError, getErrorMessage, toFailure } from "../shared/result.ts";
import { parseArgs, hasOwn } from "../shared/tooling.ts";

const inputSchema = z.object({
  data: z.unknown().optional().describe(
    "Inline JSON value to convert (only valid with inputFormat=json, or omitted). Use text instead to convert YAML/XML/CSV text. Provide exactly one of data, text or file.",
  ),
  text: z.string().optional().describe(
    "Inline source text to parse and convert. Requires inputFormat. Provide exactly one of data, text or file.",
  ),
  file: z.string().optional().describe(
    "Path to a source file. inputFormat is inferred from .json, .yaml/.yml, .xml or .csv when omitted. Provide exactly one of data, text or file.",
  ),
  inputFormat: z.enum(["json", "yaml", "yml", "xml", "csv"]).optional().describe(
    "Format of the source. Optional for file when the extension is .json, .yaml, .yml, .xml or .csv; required for text; must be json (or omitted) for data.",
  ),
  outputFormat: z.enum(["json", "yaml", "xml", "csv"]).describe(
    "Format to produce.",
  ),
  yaml: z.object({
    multiDocument: z.boolean().optional().describe(
      "When reading YAML with several documents, convert them as an array of documents. Default false (multiple documents are an error).",
    ),
  }).optional().describe("YAML input options."),
  xml: z.object({
    rootName: z.string().optional().describe(
      "JSON -> XML: use this root element name and treat the whole JSON value as its content. Without it, the root must be an object with exactly one key.",
    ),
    declaration: z.boolean().optional().describe(
      "Include <?xml version=\"1.0\" encoding=\"UTF-8\"?>. Default true.",
    ),
    indent: z.number().int().min(0).max(8).optional().describe(
      "Spaces per indentation level. Default 2; 0 for compact output.",
    ),
  }).optional().describe("XML output options."),
  csv: z.object({
    delimiter: z.string().optional().describe("Single-character field delimiter. Default ','."),
    quote: z.string().optional().describe("Single-character quote character. Default '\"'."),
    header: z.boolean().optional().describe(
      "CSV input: first row contains headers (default true; false yields arrays of strings). CSV output: write a header row (default true).",
    ),
    columns: z.array(z.string()).optional().describe(
      "CSV output: explicit columns to include, in order. Default is the union of object keys in first-seen order.",
    ),
  }).optional().describe("CSV input/output options."),
  outputPath: z.string().optional().describe(
    "Write the converted output to this file atomically. Without it the converted text is returned inline, up to 1 MiB.",
  ),
  overwrite: z.boolean().optional().describe(
    "Allow replacing an existing outputPath (including the source file). Default false.",
  ),
  dryRun: z.boolean().optional().describe(
    "Run the full conversion and validate output-path rules, but do not write outputPath. Default false.",
  ),
});

function decodeUtf8Strict(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ToolError(
      "INVALID_ENCODING",
      `${label} is not valid UTF-8 text. Convert it to UTF-8 before using json_convert.`,
    );
  }
}

function parseStructured(
  format: TDataFormat,
  content: string | Uint8Array,
  options: {
    yaml?: { multiDocument?: boolean };
    csv?: { delimiter?: string; quote?: string; header?: boolean; columns?: string[] };
  },
): JValue {
  switch (format) {
    case "json": {
      if (typeof content === "string") return parseJsonTextToValue(content);
      throw new ToolError("INTERNAL_ERROR", "JSON byte parsing goes through parseFileToValue.");
    }
    case "yaml":
      return parseYamlToJValue(
        typeof content === "string" ? content : decodeUtf8Strict(content, "The YAML file"),
        options.yaml ?? {},
      );
    case "xml":
      return parseXmlToJValue(
        typeof content === "string" ? content : decodeUtf8Strict(content, "The XML file"),
      );
    case "csv":
      return parseCsvToJValue(
        typeof content === "string" ? content : decodeUtf8Strict(content, "The CSV file"),
        options.csv ?? {},
      );
  }
}

function serializeStructured(
  value: JValue,
  format: TDataFormat,
  options: {
    xml?: { rootName?: string; declaration?: boolean; indent?: number };
    csv?: { delimiter?: string; quote?: string; header?: boolean; columns?: string[] };
  },
  warnings: string[],
): string {
  switch (format) {
    case "json":
      return serializeValue(value, { pretty: true, indentUnit: "  ", trailingNewline: true });
    case "yaml":
      return emitYaml(value);
    case "xml":
      return emitXml(value, options.xml ?? {});
    case "csv": {
      const result = emitCsv(value, options.csv ?? {});
      if (result.nestedCells) {
        warnings.push(
          "Nested objects/arrays were written as compact JSON strings inside CSV cells. Use csv.columns to select scalar columns when a flat table is required.",
        );
      }
      return result.text;
    }
  }
}

export function toolMeta() {
  return {
    name: "json_convert",
    title: "Convert Between JSON, YAML, XML and CSV",
    description:
      "Convert JSON to/from YAML, XML and CSV, in either direction, from inline data, inline text or a file. " +
      "JSON -> YAML emits YAML 1.2 block style with quoted strings and exact number lexemes. YAML -> JSON uses the YAML 1.2 core schema with arbitrary-precision integers (comments/anchors/tags are not preserved). " +
      "XML uses a canonical mapping: the root is wrapped as {\"rootName\": value}; attributes are \"@name\"; repeated sibling elements are arrays; text-only elements are strings; elements with attributes/children keep text in \"#text\". JSON -> XML accepts that shape directly (or xml.rootName), rejects invalid names, and rejects mixed text+element content. DOCTYPE and mixed-content XML are rejected, never silently dropped. " +
      "CSV -> JSON: with csv.header=true (default) an array of objects whose cells are strings (no type inference, preserving leading zeros/precision); with csv.header=false an array of string arrays. JSON -> CSV requires an array of objects; columns are the union of keys in first-seen order or csv.columns; nested values become compact JSON strings (reported as a warning); quoting follows RFC 4180 with configurable delimiter/quote. " +
      "Conversions load and validate the whole document in memory: inputs are limited to 64 MiB and inline output (no outputPath) to 1 MiB; use outputPath for larger converted files. OutputPath is written atomically, refuses to replace an existing file unless overwrite=true, and supports dryRun. For large JSON inspection/editing without conversion, the other json_* tools stream the file with bounded memory.",
    tags: ["convert", "yaml", "xml", "csv"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export async function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const hasData = hasOwn(parsed as object, "data") && parsed.data !== undefined;
    const hasText = parsed.text !== undefined;
    const hasFile = parsed.file !== undefined;
    const provided = [hasData, hasText, hasFile].filter(Boolean).length;
    if (provided > 1) {
      throw new ToolError(
        "INVALID_INPUT",
        "Provide exactly one source: data (inline JSON value), text (inline source text) or file (source file).",
      );
    }
    if (provided === 0) {
      throw new ToolError(
        "INVALID_INPUT",
        "A source is required: provide data (inline JSON value), text (inline source text) or file (source file).",
      );
    }

    const outputFormat = normalizeFormat(parsed.outputFormat, "outputFormat");
    let inputFormat: TDataFormat;
    const explicitInput = parsed.inputFormat !== undefined
      ? normalizeFormat(parsed.inputFormat, "inputFormat")
      : null;

    const warnings: string[] = [];
    let value: JValue;
    let inputInfo: Record<string, unknown>;
    let inputTextBytes: number | null = null;

    if (hasData) {
      if (explicitInput !== null && explicitInput !== "json") {
        throw new ToolError(
          "INVALID_INPUT",
          "data is already a JSON value; omit inputFormat or set it to json. Use text to provide YAML/XML/CSV text.",
        );
      }
      inputFormat = "json";
      value = fromJs(parsed.data);
      inputInfo = { kind: "inline", source: "data" };
    } else if (hasText) {
      if (explicitInput === null) {
        throw new ToolError(
          "INVALID_INPUT",
          "inputFormat is required when the source is text (json, yaml, xml or csv).",
        );
      }
      inputFormat = explicitInput;
      const text = parsed.text!;
      const encoded = new TextEncoder().encode(text);
      inputTextBytes = encoded.length;
      if (encoded.length > MAX_CONVERSION_INPUT_BYTES) {
        throw new ToolError(
          "INPUT_TOO_LARGE_FOR_CONVERSION",
          `The inline text is ${encoded.length} bytes, above the ${MAX_CONVERSION_INPUT_BYTES}-byte conversion limit.`,
        );
      }
      value = parseStructured(inputFormat, text, { yaml: parsed.yaml, csv: parsed.csv });
      inputInfo = { kind: "inline", source: "text", bytes: encoded.length };
    } else {
      const file = resolveExistingFile(parsed.file);
      const inferred = explicitInput ?? formatFromPath(file.relativePath);
      if (inferred === null) {
        throw new ToolError(
          "INVALID_INPUT",
          `Could not infer inputFormat from "${file.relativePath}". Pass inputFormat (json, yaml, xml or csv).`,
        );
      }
      inputFormat = inferred;
      const size = Deno.statSync(file.absolutePath).size;
      if (size > MAX_CONVERSION_INPUT_BYTES) {
        throw new ToolError(
          "FILE_TOO_LARGE_FOR_CONVERSION",
          `"${file.relativePath}" is ${size} bytes, above the ${MAX_CONVERSION_INPUT_BYTES}-byte conversion limit.`,
          {
            details: { size, limit: MAX_CONVERSION_INPUT_BYTES },
            hint: "Conversions run in memory. For very large files, inspect/edit natively with the streaming json_* tools, or split the data before converting.",
          },
        );
      }
      if (inputFormat === "json") {
        value = parseFileToValue(file.absolutePath);
      } else {
        const bytes = Deno.readFileSync(file.absolutePath);
        inputTextBytes = bytes.length;
        value = parseStructured(inputFormat, bytes, { yaml: parsed.yaml, csv: parsed.csv });
      }
      inputInfo = {
        kind: "file",
        path: file.relativePath,
        format: inputFormat,
        size,
      };
    }

    if (inputFormat === "yaml") {
      warnings.push(
        "YAML comments, anchors, aliases and tags are not preserved in the converted output. YAML integers keep arbitrary precision; fractional numbers use the parser's IEEE-754 value.",
      );
    } else if (inputFormat === "xml") {
      warnings.push(
        "XML comments and processing instructions are ignored, and namespace prefixes are kept only as literal name prefixes.",
      );
    } else if (inputFormat === "csv") {
      warnings.push(
        "CSV cells were imported as strings; numeric and boolean values are not inferred, preserving leading zeros and exact digits.",
      );
    }
    void inputTextBytes;

    const text = serializeStructured(
      value,
      outputFormat,
      { xml: parsed.xml, csv: parsed.csv },
      warnings,
    );
    const outputBytes = new TextEncoder().encode(text);

    let outputTargetInfo: Record<string, unknown> | undefined;
    let plannedOutputPath: string | undefined;
    if (parsed.outputPath !== undefined) {
      const target = resolveTargetFile(parsed.outputPath);
      const existed = fileExists(target.absolutePath);
      if (existed && parsed.overwrite !== true) {
        throw new ToolError(
          "OUTPUT_EXISTS",
          `The output file "${target.relativePath}" already exists.`,
          {
            details: { outputPath: target.relativePath },
            hint: "Pass overwrite=true to replace it, or choose a new outputPath.",
          },
        );
      }
      if (parsed.dryRun) {
        plannedOutputPath = target.relativePath;
      } else {
        const written = writeAtomically(
          target.absolutePath,
          (sink) => sink.write(outputBytes),
        );
        outputTargetInfo = {
          path: target.relativePath,
          bytesWritten: written.bytesWritten,
          sha256: written.sha256,
        };
      }
    } else if (outputBytes.length > MAX_INLINE_OUTPUT_BYTES) {
      throw new ToolError(
        "OUTPUT_TOO_LARGE",
        `The converted output is ${outputBytes.length} bytes, above the ${MAX_INLINE_OUTPUT_BYTES}-byte inline limit.`,
        {
          details: { bytes: outputBytes.length, limit: MAX_INLINE_OUTPUT_BYTES },
          hint: "Provide outputPath to write the converted file atomically instead of returning it inline.",
        },
      );
    }

    const dryRun = parsed.dryRun === true;
    return {
      ok: true,
      input: inputInfo,
      inputFormat,
      outputFormat,
      bytes: outputBytes.length,
      ...(parsed.outputPath === undefined ? { text } : {}),
      ...(outputTargetInfo !== undefined ? { target: outputTargetInfo } : {}),
      ...(dryRun ? { dryRun: true } : {}),
      ...(plannedOutputPath !== undefined ? { plannedOutputPath } : {}),
      warnings,
    };
  } catch (error) {
    if (error instanceof Deno.errors.PermissionDenied) {
      return toFailure(new ToolError("PERMISSION_DENIED", getErrorMessage(error)));
    }
    return toFailure(error);
  }
}
