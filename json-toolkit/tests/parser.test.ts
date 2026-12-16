import assert from "node:assert/strict";
import { serializeValue } from "../shared/model.ts";
import { parseJsonBytesToValue, parseJsonTextToValue } from "../shared/parser.ts";
import { toolHandler as format } from "../tools/format.ts";
import { toolHandler as read } from "../tools/read.ts";
import { toolHandler as validate } from "../tools/validate.ts";
import {
  readProjectFile,
  withTempProject,
  writeProjectFile,
  type AnyRecord,
} from "./helpers.ts";

function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const STRING_POOL = [
  "plain",
  'quote " and slash \\',
  "line\nbreak\ttab\rreturn",
  "\u0000\u0001\u001f control",
  "acentos: áéíóú ñ ü",
  "emoji 😀🚀🧪",
  "</script> & 'single'",
  "",
  "\u2028\u2029",
];

function randomValue(rand: () => number, depth: number): unknown {
  const roll = rand();
  if (depth >= 4 || roll < 0.45) {
    const type = Math.floor(rand() * 6);
    switch (type) {
      case 0:
        return null;
      case 1:
        return rand() < 0.5;
      case 2:
        return Math.floor((rand() - 0.5) * 2_000_000);
      case 3:
        return Math.round((rand() * 2000 - 1000) * 1000) / 1000;
      case 4:
        // JSON.stringify escapes lone surrogates, so this exercises that path too.
        return rand() < 0.2 ? "\ud800" : STRING_POOL[Math.floor(rand() * STRING_POOL.length)]!;
      default:
        return STRING_POOL[Math.floor(rand() * STRING_POOL.length)]!;
    }
  }
  if (roll < 0.72) {
    const length = Math.floor(rand() * 5);
    return Array.from({ length }, () => randomValue(rand, depth + 1));
  }
  const object: Record<string, unknown> = {};
  const size = Math.floor(rand() * 5);
  for (let i = 0; i < size; i++) {
    const keyRoll = rand();
    const key = keyRoll < 0.25
      ? ["a/b", "til~de", "dot.key", "with space", ""][Math.floor(rand() * 5)]!
      : `k${i}_${Math.floor(rand() * 100)}`;
    object[key] = randomValue(rand, depth + 1);
  }
  return object;
}

Deno.test("parser and streaming formatter agree with JSON on randomized documents", async () => {
  await withTempProject(async (root) => {
    const rand = makeRandom(0xC0FFEE);
    for (let iteration = 0; iteration < 40; iteration++) {
      const value = randomValue(rand, 0);
      const original = JSON.stringify(value);
      writeProjectFile(root, "random.json", original);

      const validateResult = await validate({ file: "random.json" }) as AnyRecord;
      assert.equal(validateResult.valid, true, `iteration ${iteration}: ${JSON.stringify(validateResult)}`);

      const mini = await format({
        file: "random.json",
        mode: "minify",
        outputPath: "mini.json",
        overwrite: true,
      }) as AnyRecord;
      assert.equal(mini.ok, true, `iteration ${iteration}: ${JSON.stringify(mini)}`);
      const minified = readProjectFile(root, "mini.json");
      assert.equal(minified, JSON.stringify(JSON.parse(minified)));

      const pretty = await format({
        file: "random.json",
        mode: "pretty",
        indent: 3,
        outputPath: "pretty.json",
        overwrite: true,
      }) as AnyRecord;
      assert.equal(pretty.ok, true);
      assert.deepEqual(JSON.parse(readProjectFile(root, "pretty.json")), JSON.parse(original));

      const full = await read({
        file: "random.json",
        path: "",
        view: "full",
        maxBytes: 1024 * 1024,
      }) as AnyRecord;
      assert.equal(full.ok, true);
      assert.deepEqual(full.value, JSON.parse(original));

      const parsedTree = parseJsonBytesToValue(new TextEncoder().encode(original));
      assert.deepEqual(JSON.parse(serializeValue(parsedTree, { pretty: true, indentUnit: "  " })), JSON.parse(original));
    }
  });
});

Deno.test("parser enforces strict JSON rules and depth limits", () => {
  const invalid: [string, string][] = [
    ["", "EMPTY_INPUT"],
    ["{,}", "UNEXPECTED_TOKEN"],
    ['{"a":1,}', "TRAILING_COMMA"],
    ["[1,]", "TRAILING_COMMA"],
    ['{"a" 1}', "UNEXPECTED_TOKEN"],
    ['{"a":1 "b":2}', "UNEXPECTED_TOKEN"],
    ["01", "INVALID_NUMBER"],
    ["-", "INVALID_NUMBER"],
    ["1.", "INVALID_NUMBER"],
    ["1e", "INVALID_NUMBER"],
    ["1e+", "INVALID_NUMBER"],
    ["+1", "UNEXPECTED_TOKEN"],
    [".5", "UNEXPECTED_TOKEN"],
    ["NaN", "UNEXPECTED_TOKEN"],
    ["tru", "INVALID_LITERAL"],
    ["nul", "INVALID_LITERAL"],
    ['"abc', "UNTERMINATED_STRING"],
    ['"a\nb"', "UNESCAPED_CONTROL_CHARACTER"],
    ['"\\x"', "INVALID_ESCAPE"],
    ['"\\u12G4"', "INVALID_ESCAPE"],
    ["1 2", "TRAILING_CONTENT"],
    ["[1] x", "TRAILING_CONTENT"],
  ];
  for (const [text, code] of invalid) {
    let caught: unknown;
    try {
      parseJsonTextToValue(text);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught, `expected failure for ${JSON.stringify(text)}`);
    assert.equal((caught as { code?: string }).code, code, JSON.stringify(text));
  }

  let deep = "";
  for (let i = 0; i < 600; i++) deep += "[";
  deep += "0";
  for (let i = 0; i < 600; i++) deep += "]";
  assert.throws(() => parseJsonTextToValue(deep), /maximum supported depth|MAX_DEPTH/);

  // A valid depth below the limit still works.
  let okay = "";
  for (let i = 0; i < 300; i++) okay += "[";
  okay += "0";
  for (let i = 0; i < 300; i++) okay += "]";
  assert.ok(parseJsonTextToValue(okay));
});

Deno.test("parser decodes Unicode escapes, surrogate pairs and rejects invalid UTF-8", () => {
  assert.equal(
    parseJsonTextToValue('"\\u00e1 \\uD83D\\uDE00 \\uD800 \\/ \\b\\f\\n\\r\\t"'),
    "á 😀 \ud800 / \b\f\n\r\t",
  );
  const invalidUtf8 = new Uint8Array([0x22, 0xff, 0x22]);
  assert.throws(() => parseJsonBytesToValue(invalidUtf8), /invalid UTF-8|UTF-8/);
  const invalidBom = new Uint8Array([0xef, 0x00, 0x22, 0x61, 0x22]);
  assert.throws(() => parseJsonBytesToValue(invalidBom), /byte order mark|UTF-8/);
});
