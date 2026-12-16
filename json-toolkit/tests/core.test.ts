import assert from "node:assert/strict";
import { parsePath, formatPointer } from "../shared/path.ts";
import { toolHandler as find } from "../tools/find.ts";
import { toolHandler as keys } from "../tools/keys.ts";
import { toolHandler as read } from "../tools/read.ts";
import { toolHandler as validate } from "../tools/validate.ts";
import {
  readProjectFile,
  withTempProject,
  writeProjectFile,
  type AnyRecord,
} from "./helpers.ts";

const DATA = {
  users: [
    { name: "Alice", age: 30, role: "admin", tags: ["a", "b"] },
    { name: "Bob", age: 17, role: "guest", tags: [] },
    { name: "Carol", age: 42, role: "admin", tags: ["x"] },
  ],
  meta: { "a.b": { "x/y": "slash", "til~de": 7 }, active: true },
  limits: { max: 100.5, min: 0 },
};

Deno.test("path parsing accepts dot shorthand, JSON Pointer and arrays", () => {
  assert.deepEqual(parsePath("foo.bar.1.zoo"), ["foo", "bar", "1", "zoo"]);
  assert.deepEqual(parsePath("/foo/bar/1/zoo"), ["foo", "bar", "1", "zoo"]);
  assert.deepEqual(parsePath(["foo", "a.b", 1]), ["foo", "a.b", "1"]);
  assert.deepEqual(parsePath(""), []);
  assert.deepEqual(parsePath("$"), []);
  assert.deepEqual(parsePath("a\\.b.c"), ["a.b", "c"]);
  assert.deepEqual(parsePath("/a~1b/c~0d"), ["a/b", "c~d"]);
  assert.equal(formatPointer(["a/b", "c~d", 0]), "/a~1b/c~0d/0");
  assert.throws(() => parsePath("/bad~2escape"), /Invalid JSON Pointer/);
  assert.throws(() => parsePath("a..b"), /empty segments/);
  assert.throws(() => parsePath({}), /INVALID_PATH|must be/);
});

Deno.test("read resolves every path form and returns bounded scalar previews", async () => {
  for (const pathInput of ["users.1.name", "/users/1/name", ["users", 1, "name"]]) {
    const result = await read({ data: DATA, path: pathInput }) as AnyRecord;
    assert.equal(result.ok, true);
    assert.equal(result.path, "/users/1/name");
    assert.equal(result.type, "string");
    assert.equal(result.value, "Bob");
    assert.equal(result.view, "scalar");
  }

  const escaped = await read({ data: DATA, path: "/meta/a.b/x~1y" }) as AnyRecord;
  assert.equal(escaped.value, "slash");
  assert.equal((await read({ data: DATA, path: "meta.a\\.b.til~de" }) as AnyRecord).value, 7);

  const long = await read({
    data: { text: "abcdefghij" },
    path: "text",
    maxStringLength: 4,
  }) as AnyRecord;
  assert.deepEqual(long.value, "abcd");
  assert.equal(long.truncated, true);
  assert.equal(long.length, 10);
});

Deno.test("read container summary paginates and view=full enforces maxBytes", async () => {
  const page1 = await read({ data: DATA, path: "users", limit: 2 }) as AnyRecord;
  assert.equal(page1.ok, true);
  assert.equal(page1.view, "summary");
  assert.equal(page1.type, "array");
  assert.equal(page1.total, 3);
  assert.equal(page1.returned, 2);
  assert.equal(page1.entries[0].index, 0);
  assert.equal(page1.entries[0].type, "object");
  assert.equal(page1.entries[0].path, "/users/0");
  assert.ok(page1.nextCursor);
  assert.equal("value" in page1.entries[0], false);

  const page2 = await read({
    data: DATA,
    path: "users",
    limit: 2,
    cursor: page1.nextCursor,
  }) as AnyRecord;
  assert.equal(page2.returned, 1);
  assert.equal(page2.entries[0].path, "/users/2");
  assert.equal(page2.nextCursor, undefined);

  const full = await read({ data: DATA, path: "users.0", view: "full" }) as AnyRecord;
  assert.equal(full.view, "full");
  assert.equal(full.value.name, "Alice");
  assert.deepEqual(full.value.tags, ["a", "b"]);

  const tooLarge = await read({
    data: DATA,
    path: "users",
    view: "full",
    maxBytes: 20,
  }) as AnyRecord;
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.error.code, "OUTPUT_TOO_LARGE");

  const missing = await read({ data: DATA, path: "users.9.name" }) as AnyRecord;
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "PATH_NOT_FOUND");
});

Deno.test("keys lists every child type, filters by key/value and paginates", async () => {
  const rootKeys = await keys({ data: DATA }) as AnyRecord;
  assert.equal(rootKeys.ok, true);
  assert.deepEqual(rootKeys.keys.map((k: AnyRecord) => k.key), ["users", "meta", "limits"]);
  assert.equal(rootKeys.keys[0].type, "array");
  assert.equal(rootKeys.keys[1].type, "object");

  const patterns = await keys({ data: DATA, path: "users.0", keyPattern: "^a" }) as AnyRecord;
  assert.deepEqual(patterns.keys.map((k: AnyRecord) => k.key), ["age"]);

  const numeric = await keys({
    data: DATA,
    path: "users.0",
    where: { type: "number", gte: 18 },
  }) as AnyRecord;
  assert.deepEqual(numeric.keys.map((k: AnyRecord) => k.key), ["age"]);

  const arrays = await keys({
    data: DATA,
    path: "users.0",
    where: { type: "array" },
  }) as AnyRecord;
  assert.deepEqual(arrays.keys.map((k: AnyRecord) => k.key), ["tags"]);

  const contains = await keys({
    data: DATA,
    path: "users.0",
    where: { contains: "LIC", caseSensitive: false },
  }) as AnyRecord;
  assert.deepEqual(contains.keys.map((k: AnyRecord) => k.key), ["name"]);

  const page1 = await keys({ data: DATA, path: "users.0", limit: 2 }) as AnyRecord;
  assert.equal(page1.keys.length, 2);
  const page2 = await keys({
    data: DATA,
    path: "users.0",
    limit: 2,
    cursor: page1.nextCursor,
  }) as AnyRecord;
  assert.equal(page2.keys.length, 2);
  const names = [...page1.keys, ...page2.keys].map((k: AnyRecord) => k.key);
  assert.deepEqual(names, ["name", "age", "role", "tags"]);

  const scalarTarget = await keys({ data: DATA, path: "users.0.name" }) as AnyRecord;
  assert.equal(scalarTarget.ok, false);
  assert.equal(scalarTarget.error.code, "TYPE_MISMATCH");

  const arrayTarget = await keys({ data: DATA, path: "users" }) as AnyRecord;
  assert.equal(arrayTarget.ok, false);
  assert.equal(arrayTarget.error.code, "TYPE_MISMATCH");
});

Deno.test("find supports first, last, all, count, key-only and value predicates", async () => {
  const first = await find({ data: DATA, key: "name", where: { equals: "Carol" } }) as AnyRecord;
  assert.equal(first.mode, "first");
  assert.equal(first.found, true);
  assert.equal(first.match.path, "/users/2/name");
  assert.equal(first.match.key, "name");
  assert.equal(first.match.value, "Carol");

  const last = await find({
    data: DATA,
    where: { equals: "admin" },
    mode: "last",
  }) as AnyRecord;
  assert.equal(last.found, true);
  assert.equal(last.match.path, "/users/2/role");

  const adults = await find({
    data: DATA,
    where: { type: "number", gte: 18 },
    mode: "all",
  }) as AnyRecord;
  assert.deepEqual(adults.matches.map((m: AnyRecord) => m.path), [
    "/users/0/age",
    "/users/2/age",
    "/limits/max",
  ]);

  const count = await find({
    data: DATA,
    keyPattern: "^name$",
    mode: "count",
  }) as AnyRecord;
  assert.equal(count.count, 3);

  const containerByKey = await find({ data: DATA, key: "meta" }) as AnyRecord;
  assert.equal(containerByKey.found, true);
  assert.equal(containerByKey.match.type, "object");

  const objects = await find({ data: DATA, where: { type: "object" }, mode: "all" }) as AnyRecord;
  assert.equal(objects.matches[0].path, "");
  assert.equal(objects.matches[0].type, "object");
  assert.ok(objects.matches.some((m: AnyRecord) => m.path === "/users/0"));
  assert.ok(objects.matches.some((m: AnyRecord) => m.path === "/meta"));
  assert.ok(objects.matches.some((m: AnyRecord) => m.path === "/users/1"));

  const scoped = await find({
    data: DATA,
    path: "users.0",
    where: { type: "string" },
    key: "role",
    mode: "first",
  }) as AnyRecord;
  assert.equal(scoped.match.path, "/users/0/role");

  const shallow = await find({
    data: DATA,
    where: { type: "number" },
    maxDepth: 1,
    mode: "count",
  }) as AnyRecord;
  assert.equal(shallow.count, 0); // root numbers start at depth 2 (limits.max)

  const missingFilter = await find({ data: DATA }) as AnyRecord;
  assert.equal(missingFilter.ok, false);
  assert.equal(missingFilter.error.code, "INVALID_INPUT");

  const caseInsensitive = await find({
    data: DATA,
    where: { equals: "ALICE", caseSensitive: false },
  }) as AnyRecord;
  assert.equal(caseInsensitive.match.path, "/users/0/name");

  const regex = await find({
    data: DATA,
    where: { regex: "^C.r.l$" },
  }) as AnyRecord;
  assert.equal(regex.match.value, "Carol");
});

Deno.test("find paginates all matches with nextCursor", async () => {
  const all: string[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 10; guard++) {
    const page = await find({
      data: DATA,
      where: { type: "string" },
      mode: "all",
      limit: 2,
      cursor,
    }) as AnyRecord;
    assert.equal(page.ok, true);
    assert.ok(page.returned <= 2);
    all.push(...page.matches.map((m: AnyRecord) => m.path));
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  assert.equal(new Set(all).size, all.length);
  assert.ok(all.length >= 8);
  assert.equal(all[0], "/users/0/name");
  assert.equal(all[all.length - 1], "/meta/a.b/x~1y");
});

Deno.test("validate reports valid files and precise syntax/duplicate errors with SHA-256", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "ok.json", '{"a":1,"b":[true,null,"x"]}');
    const valid = await validate({ file: "ok.json" }) as AnyRecord;
    assert.equal(valid.ok, true);
    assert.equal(valid.valid, true);
    assert.equal(valid.root.type, "object");
    assert.equal(valid.root.children, 2);
    assert.match(valid.file.sha256, /^[0-9a-f]{64}$/);

    writeProjectFile(root, "bom.json", "\uFEFF{\"a\":1}\n");
    assert.equal((await validate({ file: "bom.json" }) as AnyRecord).valid, true);

    const badCases: [string, string][] = [
      ["trailing-comma.json", '{"a": 1,}'],
      ["comment.json", '{"a": 1 // no\n}'],
      ["leading-zero.json", '{"a": 01}'],
      ["bad-escape.json", '{"a": "\\q"}'],
      ["single-quote.json", "{'a': 1}"],
      ["root-trailing.json", "1 2"],
      ["empty.json", "   "],
    ];
    for (const [name, content] of badCases) {
      writeProjectFile(root, name, content);
      const result = await validate({ file: name }) as AnyRecord;
      assert.equal(result.ok, true, name);
      assert.equal(result.valid, false, name);
      assert.equal(typeof result.error.line, "number", name);
      assert.equal(typeof result.error.column, "number", name);
      assert.ok(result.file.sha256.length === 64, name);
    }

    writeProjectFile(root, "duplicate.json", '{\n  "a": 1,\n  "a": 2\n}');
    const duplicate = await validate({ file: "duplicate.json" }) as AnyRecord;
    assert.equal(duplicate.valid, false);
    assert.equal(duplicate.error.code, "DUPLICATE_KEY");
    assert.equal(duplicate.error.line, 3);
    assert.equal(duplicate.error.pointer, "/a");

    const missing = await validate({ file: "nope.json" }) as AnyRecord;
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "FILE_NOT_FOUND");
  });
});

Deno.test("file reads preserve large number lexemes and report them safely", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(
      root,
      "numbers.json",
      '{"huge": 9007199254740993, "decimal": 1.234567890123456789, "ok": 12.5, "sci": 1e400}',
    );
    assert.equal(readProjectFile(root, "numbers.json").includes("9007199254740993"), true);

    const huge = await read({ file: "numbers.json", path: "huge" }) as AnyRecord;
    assert.deepEqual(huge.value, { type: "number", raw: "9007199254740993" });

    const decimal = await read({ file: "numbers.json", path: "decimal" }) as AnyRecord;
    assert.deepEqual(decimal.value, { type: "number", raw: "1.234567890123456789" });

    const ok = await read({ file: "numbers.json", path: "ok" }) as AnyRecord;
    assert.equal(ok.value, 12.5);

    const sci = await read({ file: "numbers.json", path: "sci" }) as AnyRecord;
    assert.deepEqual(sci.value, { type: "number", raw: "1e400" });

    const equal = await find({
      file: "numbers.json",
      where: { equals: 9007199254740993 },
      mode: "count",
    }) as AnyRecord;
    // The literal passed through JS is already rounded, so it must NOT match the exact file value.
    assert.equal(equal.ok, true);
    assert.equal(equal.count, 0);
  });
});

Deno.test("file read handles BOM, CRLF and inline/full large strings without loading unrelated content", async () => {
  await withTempProject(async (root) => {
    const text = "x".repeat(500_000);
    writeProjectFile(root, "data.json", `\uFEFF{\r\n  "head": 1,\r\n  "text": ${JSON.stringify(text)},\r\n  "tail": "end"\r\n}\r\n`);

    const summary = await read({ file: "data.json", path: "text", maxStringLength: 5 }) as AnyRecord;
    assert.equal(summary.value, "xxxxx");
    assert.equal(summary.truncated, true);
    assert.equal(summary.length, 500_000);

    const tail = await read({ file: "data.json", path: "tail" }) as AnyRecord;
    assert.equal(tail.value, "end");

    const tooBig = await read({ file: "data.json", path: "text", view: "full", maxBytes: 1000 }) as AnyRecord;
    assert.equal(tooBig.ok, false);
    assert.equal(tooBig.error.code, "OUTPUT_TOO_LARGE");

    const full = await read({ file: "data.json", path: "text", view: "full", maxBytes: 600_000 }) as AnyRecord;
    assert.equal(full.value.length, 500_000);
  });
});
