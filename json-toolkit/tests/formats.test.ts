import assert from "node:assert/strict";
import { toolHandler as convert } from "../tools/convert.ts";
import { toolHandler as format } from "../tools/format.ts";
import { toolHandler as read } from "../tools/read.ts";
import { toolHandler as validate } from "../tools/validate.ts";
import {
  readProjectFile,
  withTempProject,
  writeProjectFile,
  type AnyRecord,
} from "./helpers.ts";

Deno.test("json_format inline and files produce equivalent pretty/minified JSON", async () => {
  await withTempProject(async (root) => {
    const inline = await format({
      data: { a: [1, { b: "x y", c: [] }], empty: {}, big: 1 },
      mode: "pretty",
      indent: 4,
    }) as AnyRecord;
    assert.equal(inline.ok, true);
    assert.equal(
      inline.text,
      '{\n    "a": [\n        1,\n        {\n            "b": "x y",\n            "c": []\n        }\n    ],\n    "empty": {},\n    "big": 1\n}\n',
    );
    const mini = await format({ data: { a: [1, { b: "x y" }] }, mode: "minify" }) as AnyRecord;
    assert.equal(mini.text, '{"a":[1,{"b":"x y"}]}');

    writeProjectFile(root, "a.json", '{"a":[1,{"b":"x y","c":[]},true,null],"big":9007199254740993}');
    const pretty = await format({ file: "a.json", mode: "pretty", outputPath: "pretty.json" }) as AnyRecord;
    assert.equal(pretty.ok, true);
    assert.equal(pretty.target.inPlace, false);
    assert.equal(
      readProjectFile(root, "pretty.json"),
      '{\n  "a": [\n    1,\n    {\n      "b": "x y",\n      "c": []\n    },\n    true,\n    null\n  ],\n  "big": 9007199254740993\n}\n',
    );

    const inPlace = await format({ file: "pretty.json", mode: "minify", outputPath: "pretty.json" }) as AnyRecord;
    assert.equal(inPlace.ok, true);
    assert.equal(inPlace.target.inPlace, true);
    assert.equal(
      readProjectFile(root, "pretty.json"),
      '{"a":[1,{"b":"x y","c":[]},true,null],"big":9007199254740993}',
    );
    assert.equal((await validate({ file: "pretty.json" }) as AnyRecord).valid, true);
  });
});

Deno.test("json_format file contract: output required, overwrite, dryRun, hash and invalid input", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "a.json", '{"x":1}');
    writeProjectFile(root, "exists.json", "keep");
    assert.equal((await format({ file: "a.json", mode: "pretty" }) as AnyRecord).error.code, "INVALID_INPUT");
    assert.equal(
      (await format({ file: "a.json", mode: "pretty", outputPath: "exists.json" }) as AnyRecord).error.code,
      "OUTPUT_EXISTS",
    );
    const dry = await format({ file: "a.json", mode: "pretty", outputPath: "a.json", dryRun: true }) as AnyRecord;
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(readProjectFile(root, "a.json"), '{"x":1}');

    const revision = (await validate({ file: "a.json" }) as AnyRecord).file.sha256;
    const stale = await format({
      file: "a.json",
      mode: "pretty",
      outputPath: "a.json",
      expectedSha256: "1".repeat(64),
    }) as AnyRecord;
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "CONTENT_HASH_MISMATCH");
    assert.equal(readProjectFile(root, "a.json"), '{"x":1}');

    const ok = await format({
      file: "a.json",
      mode: "pretty",
      outputPath: "a.json",
      expectedSha256: revision,
      trailingNewline: false,
    }) as AnyRecord;
    assert.equal(ok.ok, true);
    assert.equal(readProjectFile(root, "a.json"), '{\n  "x": 1\n}');

    writeProjectFile(root, "dupe.json", '{"a":1,"a":2}');
    const dupe = await format({ file: "dupe.json", mode: "pretty", outputPath: "dupe.json" }) as AnyRecord;
    assert.equal(dupe.ok, false);
    assert.equal(dupe.error.code, "INVALID_JSON");
    assert.equal(readProjectFile(root, "dupe.json"), '{"a":1,"a":2}');
  });
});

Deno.test("YAML conversion preserves strings, keys and large integers", async () => {
  const source = {
    plain: "hello",
    ambiguous: "true",
    numericString: "00123",
    number: 12.5,
    nullValue: null,
    yesString: "yes",
    "weird key: #": "value: with colon",
    nested: [1, { a: "b" }, []],
    emptyObject: {},
  };
  const yaml = await convert({ data: source, outputFormat: "yaml" }) as AnyRecord;
  assert.equal(yaml.ok, true);
  assert.equal(yaml.text.includes('"numericString": "00123"'), true);
  assert.equal(yaml.text.includes('"yesString": "yes"'), true);

  const back = await convert({ text: yaml.text, inputFormat: "yaml", outputFormat: "json" }) as AnyRecord;
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.deepEqual(JSON.parse(back.text), source);
  assert.equal(back.warnings.length, 1);

  const big = await convert({
    text: '"id": 9007199254740993\n"ok": true\n',
    inputFormat: "yaml",
    outputFormat: "json",
  }) as AnyRecord;
  assert.equal(big.ok, true);
  assert.ok(big.text.includes("9007199254740993"));
  assert.equal(big.text.includes("9007199254740992"), false);

  const jsonBig = await convert({
    text: '{"id": 9007199254740993, "decimal": 1.234567890123456789}',
    inputFormat: "json",
    outputFormat: "yaml",
  }) as AnyRecord;
  assert.equal(jsonBig.ok, true);
  assert.ok(jsonBig.text.includes('"id": 9007199254740993'));
  assert.ok(jsonBig.text.includes('"decimal": 1.234567890123456789'));

  const multi = '---\na: 1\n---\nb: 2\n';
  const multiError = await convert({ text: multi, inputFormat: "yaml", outputFormat: "json" }) as AnyRecord;
  assert.equal(multiError.ok, false);
  assert.equal(multiError.error.code, "YAML_MULTIPLE_DOCUMENTS");
  const multiOk = await convert({
    text: multi,
    inputFormat: "yaml",
    outputFormat: "json",
    yaml: { multiDocument: true },
  }) as AnyRecord;
  assert.equal(multiOk.ok, true);
  assert.deepEqual(JSON.parse(multiOk.text), [{ a: 1 }, { b: 2 }]);

  const invalid = await convert({ text: "a: [1, 2", inputFormat: "yaml", outputFormat: "json" }) as AnyRecord;
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "INVALID_YAML");
});

Deno.test("XML conversion uses the canonical mapping and rejects non-representable input", async () => {
  const json = {
    catalog: {
      "@version": "1",
      book: [
        { "@id": "1", title: "A & <B>", price: "12.5" },
        { "@id": "2", title: "C", price: "3" },
      ],
      note: "hello",
      empty: null,
    },
  };
  const xml = await convert({ data: json, outputFormat: "xml" }) as AnyRecord;
  assert.equal(xml.ok, true, JSON.stringify(xml));
  assert.ok(xml.text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<catalog version="1">'));
  assert.ok(xml.text.includes("<title>A &amp; &lt;B&gt;</title>"));
  assert.ok(xml.text.includes("<empty/>"));

  const back = await convert({ text: xml.text, inputFormat: "xml", outputFormat: "json" }) as AnyRecord;
  assert.equal(back.ok, true, JSON.stringify(back));
  const parsed = JSON.parse(back.text);
  assert.equal(parsed.catalog["@version"], "1");
  assert.equal(parsed.catalog.book.length, 2);
  assert.deepEqual(parsed.catalog.book[0], { "@id": "1", title: "A & <B>", price: "12.5" });
  assert.equal(parsed.catalog.note, "hello");
  assert.equal(parsed.catalog.empty, "");
  assert.equal(back.warnings.length, 1);

  const attrText = await convert({
    text: '<root><item id="7">text</item><empty/><flag>true</flag></root>',
    inputFormat: "xml",
    outputFormat: "json",
  }) as AnyRecord;
  assert.equal(attrText.ok, true);
  assert.deepEqual(JSON.parse(attrText.text), {
    root: {
      item: { "@id": "7", "#text": "text" },
      empty: "",
      flag: "true",
    },
  });

  const attrTextXml = await convert({
    data: { root: { item: { "@id": "7", "#text": "text" } } },
    outputFormat: "xml",
    xml: { declaration: false, indent: 0 },
  }) as AnyRecord;
  assert.equal(attrTextXml.text, '<root><item id="7">text</item></root>\n');

  const comments = await convert({
    text: "<!-- c --><root><!-- x --><a>1</a><?pi test?></root>",
    inputFormat: "xml",
    outputFormat: "json",
  }) as AnyRecord;
  assert.equal(comments.ok, true);
  assert.deepEqual(JSON.parse(comments.text), { root: { a: "1" } });

  const rootRequired = await convert({ data: { a: 1, b: 2 }, outputFormat: "xml" }) as AnyRecord;
  assert.equal(rootRequired.ok, false);
  assert.equal(rootRequired.error.code, "XML_ROOT_REQUIRED");

  const rootOption = await convert({
    data: { a: 1, b: 2 },
    outputFormat: "xml",
    xml: { rootName: "root" },
  }) as AnyRecord;
  assert.equal(rootOption.ok, true);
  assert.ok(rootOption.text.includes("<root>"));

  const invalidName = await convert({ data: { "bad name": 1 }, outputFormat: "xml" }) as AnyRecord;
  assert.equal(invalidName.ok, false);
  assert.equal(invalidName.error.code, "INVALID_XML_NAME");

  const mixedJson = await convert({
    data: { root: { "@id": "1", "#text": "hi", child: 1 } },
    outputFormat: "xml",
  }) as AnyRecord;
  assert.equal(mixedJson.ok, false);
  assert.equal(mixedJson.error.code, "UNSUPPORTED_XML_MIXED_CONTENT");

  const mixedXml = await convert({
    text: "<root>hello <b>world</b></root>",
    inputFormat: "xml",
    outputFormat: "json",
  }) as AnyRecord;
  assert.equal(mixedXml.ok, false);
  assert.equal(mixedXml.error.code, "UNSUPPORTED_XML_MIXED_CONTENT");

  const doctype = await convert({
    text: '<!DOCTYPE root [<!ENTITY x "y">]><root>&x;</root>',
    inputFormat: "xml",
    outputFormat: "json",
  }) as AnyRecord;
  assert.equal(doctype.ok, false);
  assert.equal(doctype.error.code, "UNSUPPORTED_XML");

  const invalidXml = await convert({ text: "<root><a></root>", inputFormat: "xml", outputFormat: "json" }) as AnyRecord;
  assert.equal(invalidXml.ok, false);
  assert.equal(invalidXml.error.code, "INVALID_XML");

  const multipleRoots = await convert({ text: "<a/><b/>", inputFormat: "xml", outputFormat: "json" }) as AnyRecord;
  assert.equal(multipleRoots.ok, false);
  assert.equal(multipleRoots.error.code, "UNSUPPORTED_XML");
});

Deno.test("CSV conversion handles quoting, option variants, strings-only import and shape errors", async () => {
  const records = [
    { name: "a,b", note: 'say "hi"', multiline: "line1\nline2", code: "001", age: "30" },
    { name: "c", note: "", multiline: "", code: "002", age: "4" },
  ];
  const csv = await convert({ data: records, outputFormat: "csv" }) as AnyRecord;
  assert.equal(csv.ok, true);
  assert.equal(csv.warnings.length, 0);
  assert.ok(csv.text.includes('"a,b"'));
  assert.ok(csv.text.includes('"say ""hi"""'));
  assert.ok(csv.text.includes('"line1\nline2"'));

  const back = await convert({ text: csv.text, inputFormat: "csv", outputFormat: "json" }) as AnyRecord;
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.deepEqual(JSON.parse(back.text), records);
  assert.equal(back.warnings.length, 1);

  const noHeader = await convert({
    text: "1;2\n3;4\n",
    inputFormat: "csv",
    outputFormat: "json",
    csv: { delimiter: ";", header: false },
  }) as AnyRecord;
  assert.equal(noHeader.ok, true);
  assert.deepEqual(JSON.parse(noHeader.text), [["1", "2"], ["3", "4"]]);

  const extraFields = await convert({
    text: "a,b\n1,2,3\n",
    inputFormat: "csv",
    outputFormat: "json",
  }) as AnyRecord;
  assert.equal(extraFields.ok, false);
  assert.equal(extraFields.error.code, "INVALID_CSV");

  const duplicateHeader = await convert({
    text: "a,a\n1,2\n",
    inputFormat: "csv",
    outputFormat: "json",
  }) as AnyRecord;
  assert.equal(duplicateHeader.ok, false);
  assert.equal(duplicateHeader.error.code, "INVALID_CSV");

  const unterminated = await convert({
    text: 'a,b\n"1,2\n',
    inputFormat: "csv",
    outputFormat: "json",
  }) as AnyRecord;
  assert.equal(unterminated.ok, false);
  assert.equal(unterminated.error.code, "INVALID_CSV");

  const selected = await convert({
    data: [{ a: 1, b: { x: 1 }, c: 3 }, { a: 2, c: 4 }],
    outputFormat: "csv",
    csv: { columns: ["c", "a"], delimiter: ";", header: false },
  }) as AnyRecord;
  assert.equal(selected.text, "3;1\r\n4;2\r\n");
  assert.equal(selected.warnings.length, 0);

  const nested = await convert({
    data: [{ a: 1, nested: { x: 1 } }],
    outputFormat: "csv",
  }) as AnyRecord;
  assert.equal(nested.ok, true);
  assert.ok(nested.text.includes('"{""x"":1}"'));
  assert.ok(nested.warnings[0].includes("compact JSON strings"));

  for (const badRoot of [{ a: 1 }, [1, 2]]) {
    const bad = await convert({ data: badRoot, outputFormat: "csv" }) as AnyRecord;
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, "CSV_SHAPE_ERROR");
  }
  const mixedWithColumns = await convert({
    data: [{ a: 1 }, "not-an-object"],
    outputFormat: "csv",
    csv: { columns: ["a"] },
  }) as AnyRecord;
  assert.equal(mixedWithColumns.ok, false);
  assert.equal(mixedWithColumns.error.code, "CSV_SHAPE_ERROR");

  const empty = await convert({ data: [], outputFormat: "csv" }) as AnyRecord;
  assert.equal(empty.ok, true);
  assert.equal(empty.text, "");
});

Deno.test("json_convert files, format inference, overwrite, dryRun and inline output guard", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "people.yaml", '"people":\n  - "name": "Ana"\n    "age": 30\n');
    const inferred = await convert({ file: "people.yaml", outputFormat: "json" }) as AnyRecord;
    assert.equal(inferred.ok, true);
    assert.equal(inferred.inputFormat, "yaml");
    assert.equal(inferred.outputFormat, "json");
    assert.deepEqual(JSON.parse(inferred.text), { people: [{ name: "Ana", age: 30 }] });

    writeProjectFile(root, "existing.json", "keep");
    const exists = await convert({
      file: "people.yaml",
      outputFormat: "json",
      outputPath: "existing.json",
    }) as AnyRecord;
    assert.equal(exists.ok, false);
    assert.equal(exists.error.code, "OUTPUT_EXISTS");
    assert.equal(readProjectFile(root, "existing.json"), "keep");

    const dry = await convert({
      file: "people.yaml",
      outputFormat: "json",
      outputPath: "out.json",
      dryRun: true,
    }) as AnyRecord;
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(
      (() => {
        try {
          Deno.statSync(`${root}/out.json`);
          return true;
        } catch {
          return false;
        }
      })(),
      false,
    );

    const write = await convert({
      file: "people.yaml",
      outputFormat: "json",
      outputPath: "out.json",
    }) as AnyRecord;
    assert.equal(write.ok, true);
    assert.equal(write.text, undefined);
    assert.deepEqual(JSON.parse(readProjectFile(root, "out.json")), { people: [{ name: "Ana", age: 30 }] });

    writeProjectFile(root, "unknown.txt", "{}");
    const noFormat = await convert({ file: "unknown.txt", outputFormat: "json" }) as AnyRecord;
    assert.equal(noFormat.ok, false);
    assert.equal(noFormat.error.code, "INVALID_INPUT");

    const textNoFormat = await convert({ text: "{}", outputFormat: "json" }) as AnyRecord;
    assert.equal(textNoFormat.ok, false);
    assert.equal(textNoFormat.error.code, "INVALID_INPUT");

    const dataWithYaml = await convert({ data: {}, inputFormat: "yaml", outputFormat: "json" }) as AnyRecord;
    assert.equal(dataWithYaml.ok, false);
    assert.equal(dataWithYaml.error.code, "INVALID_INPUT");

    const big = { blob: "x".repeat(1_100_000) };
    const tooBig = await convert({ data: big, outputFormat: "json" }) as AnyRecord;
    assert.equal(tooBig.ok, false);
    assert.equal(tooBig.error.code, "OUTPUT_TOO_LARGE");
    const written = await convert({ data: big, outputFormat: "json", outputPath: "big.json" }) as AnyRecord;
    assert.equal(written.ok, true);
    assert.ok(written.bytes > 1_000_000);
    const readBack = await read({ file: "big.json", path: "blob", maxStringLength: 3 }) as AnyRecord;
    assert.equal(readBack.value, "xxx");
    assert.equal(readBack.length, 1_100_000);
  });
});
