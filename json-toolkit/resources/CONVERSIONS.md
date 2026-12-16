---
name: conversions
description: "Mapping rules, options, limits and lossy cases for json_convert between JSON, YAML, XML and CSV. Read after CONCEPT and before converting formats with json_convert."
title: Conversions (YAML, XML, CSV)
mimeType: text/markdown
tags: [convert, yaml, xml, csv]
---

# Conversions: JSON ↔ YAML, XML, CSV

`json_convert` has one source and one output format. Sources are mutually exclusive:

- `data`: an inline JSON **value**. `inputFormat` must be omitted or `json`.
- `text`: inline source **text** in any input format. `inputFormat` is required.
- `file`: a source file. `inputFormat` is inferred from `.json`, `.yaml`/`.yml`, `.xml` or `.csv` when omitted, or can be passed explicitly.

`outputFormat` is required: `json`, `yaml`, `xml` or `csv`. Output goes inline as `text` unless `outputPath` is provided. Without `outputPath`, output is limited to **1 MiB** (`OUTPUT_TOO_LARGE`). With `outputPath`, an existing file is replaced only with `overwrite: true` (including the source file), the write is atomic, and `dryRun` validates without writing.

**Size limit:** conversions parse the whole document into memory. Input file/text over **64 MiB** is rejected with `FILE_TOO_LARGE_FOR_CONVERSION` or `INPUT_TOO_LARGE_FOR_CONVERSION`. Native JSON tools (`json_read`, `json_find`, `json_set`, `json_remove`, `json_patch`, `json_format`) stream instead and have no such cap.

A successful response has `input`, `inputFormat`, `outputFormat`, `bytes`, warnings, and either `text` or target info:

```json
{
  "ok": true,
  "input": { "kind": "file", "path": "data.yaml", "format": "yaml", "size": 123 },
  "inputFormat": "yaml",
  "outputFormat": "json",
  "bytes": 234,
  "text": "{ ... }",
  "warnings": ["..."]
}
```

## JSON output

JSON output is pretty-printed with two-space indentation and a trailing newline. Key order is preserved. Large integers parsed from YAML keep their exact lexeme.

## YAML

### YAML → JSON

- Uses the YAML 1.2 **core schema** with arbitrary-precision integer parsing, so large integers (such as `9007199254740993`) survive as exact JSON number lexemes. Fractional numbers use the parser's IEEE-754 value. The parser is a vendored browser build of the `yaml` package (with its license) so it performs no environment or filesystem access inside the context sandbox.
- Duplicate keys are errors. Syntax errors return `INVALID_YAML` with line/column when available.
- By default exactly one document is expected. Several documents return `YAML_MULTIPLE_DOCUMENTS`; set `yaml: { multiDocument: true }` to convert them as an array of documents.
- Comments, anchors, aliases and tags are not represented in JSON. The response carries a warning; aliases are resolved to values and comments are lost.
- Values that JSON cannot represent (binary data, non-finite numbers) are rejected with `UNSUPPORTED_VALUE`.

```json
{
  "text": "name: Ana\nage: 30\n",
  "inputFormat": "yaml",
  "outputFormat": "json"
}
```

### JSON → YAML

The emitter produces YAML 1.2 block style specifically for JSON-compatible data:

- Every object key and every string value is double-quoted with JSON escapes, so strings such as `"true"`, `"00123"` or `"null"` never turn into other YAML types.
- Numbers are emitted with their original JSON lexeme (`9007199254740993` stays exact).
- `null`, `true` and `false` use YAML core literals. Empty containers are `{}` and `[]`. Arrays use `-` entries; objects use `key: value`. Indentation is two spaces.
- No anchors, aliases, tags, comments, flow style or custom formatting options are generated.

This output is intentionally unambiguous and round-trips through the YAML 1.2 core parser used for input.

## XML

XML is not a one-to-one JSON structure, so this context uses one documented canonical mapping.

### Canonical mapping (both directions)

| XML concept | JSON representation |
|---|---|
| Root element `<catalog>...</catalog>` | Top-level object with the root name as its only key: `{ "catalog": ... }` |
| Attributes `<book id="1">` | Keys prefixed with `@`: `{ "@id": "1" }` (attribute values are strings on import) |
| Text-only element `<title>Hi</title>` | String: `"Hi"`; an empty/self-closing element `<empty/>` becomes `""` |
| Element with attributes or child elements and text | Text stored under `"#text"`: `{ "@id": "1", "#text": "Hi" }` |
| Repeated sibling elements `<book>...</book><book>...</book>` | Array under the repeated name: `{ "book": [ ... ] }` |
| Text inside an element with child elements (mixed content) | **Rejected** on import and export (`UNSUPPORTED_XML_MIXED_CONTENT`); order could not be preserved without loss |
| Comments, processing instructions | Ignored on import; warning is returned |
| DOCTYPE / DTD / entity declarations | **Rejected** on import (`UNSUPPORTED_XML`; DTD/entity expansion is disabled) |
| Namespaces | Prefixes are kept as literal parts of element/attribute names; no namespace resolution or mapping is performed |

### XML → JSON

- Requires exactly one root element with well-formed XML. Syntax errors return `INVALID_XML`; multiple roots, text outside the root or DOCTYPE return `UNSUPPORTED_XML`.
- All text and attribute values are **strings**; no number/boolean inference is done (`<price>12.5</price>` becomes `"12.5"`). Empty elements become `""`. Whitespace-only text between child elements is ignored; text-only elements preserve their text content.
- Output is always wrapped as `{ "<rootName>": value }`.

### JSON → XML

- **Root selection:** without options, the JSON root must be an object with exactly one key; that key is the root element name. With `xml.rootName`, that name is used as the root and the whole JSON value is its content. A root array is rejected (`XML_ROOT_MULTIPLE_ELEMENTS`); arrays are only for repeated child elements. A missing/multi-key root without `rootName` returns `XML_ROOT_REQUIRED`.
- Object keys starting with `@` become attributes; their values must be scalars (string, number, boolean). `#text` sets text content and must be scalar. Any other key starting with `#` returns `INVALID_XML_KEY`.
- Other keys become child elements. An array value emits the child element once per item in order; an empty array emits nothing.
- Element and attribute names are validated as XML names (start with a Unicode letter or `_`, then letters, digits, `_`, `-`, `.`, `:`). Invalid names return `INVALID_XML_NAME`; names are never silently sanitized.
- `#text` together with non-empty child elements is rejected (`UNSUPPORTED_XML_MIXED_CONTENT`).
- Scalars: strings escaped (`&`, `<`, `>`), numbers use their original lexeme, booleans become `true`/`false`, `null` and `""` become self-closing elements. XML has no null/empty distinction, so `null` reads back as `""`.
- Options: `xml.declaration` (default `true`) includes `<?xml version="1.0" encoding="UTF-8"?>`; `xml.indent` (default 2, range 0–8) sets spaces per level, and `0` emits compact XML on one line.

```json
{
  "data": {
    "catalog": {
      "@version": "1",
      "book": [
        { "@id": "1", "title": "A & B" },
        { "@id": "2", "title": "C" }
      ]
    }
  },
  "outputFormat": "xml"
}
```

Round-trip property: XML → JSON → XML reproduces the canonical structure (not comments, declaration, attribute order or exact whitespace). JSON → XML → JSON is exact only for values representable in the mapping: numbers come back as strings and `null` as `""`.

## CSV

Default delimiter is `,`; default quote character is `"`. Both are single non-newline characters and must differ. Quoting follows RFC 4180: fields containing the delimiter, quote or a line break are quoted, and quotes inside are doubled. Quoted fields may contain newlines, delimiters and doubled quotes. A UTF-8 BOM on input is ignored.

### CSV → JSON

- `csv.header: true` (default): the first non-empty row is the header. Output is an array of objects mapping each header to its cell **as a string**. Cells are never type-inferred: `"001"` stays `"001"`, `"true"` stays `"true"`, `"30"` stays `"30"`. This preserves leading zeros and numeric precision.
- `csv.header: false`: output is an array of string arrays (one per row), with no header interpretation.
- Missing trailing cells become `""`. A row with more fields than the header, an empty header name, duplicate header name, an unexpected quote inside an unquoted field or an unterminated quoted field returns `INVALID_CSV`.
- Completely blank lines are ignored. `csv.delimiter` and `csv.quote` apply to input too (for example `";"` or `"\t"`).
- The response warns that cells were imported as strings.

### JSON → CSV

- The JSON root must be an array of objects; otherwise `CSV_SHAPE_ERROR`. Every item must be an object.
- Columns are `csv.columns` when provided (non-empty strings, unique) or the union of all object keys in first-seen order. Empty arrays without columns produce empty output; an explicit `columns` list still writes the header row.
- Cell conversion: strings as-is; numbers use their original lexeme; booleans `true`/`false`; `null` and missing keys become empty cells; arrays and objects become compact JSON strings.
- When nested objects/arrays are written as JSON strings, a warning is returned. To get a flat table, select or reshape the data first or use `csv.columns` to keep only scalar columns.
- `csv.header: true` (default) writes the header row; `false` writes data rows only.
- Rows are separated by CRLF and the output ends with CRLF when non-empty.

```json
{
  "text": "name;code\nAna;001\n",
  "inputFormat": "csv",
  "outputFormat": "json",
  "csv": { "delimiter": ";" }
}
```
