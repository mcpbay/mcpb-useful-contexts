import assert from "node:assert/strict";
import { toolHandler as patch } from "../tools/patch.ts";
import { toolHandler as remove } from "../tools/remove.ts";
import { toolHandler as set } from "../tools/set.ts";
import { toolHandler as validate } from "../tools/validate.ts";
import {
  projectPath,
  readProjectFile,
  withTempProject,
  writeProjectFile,
  type AnyRecord,
} from "./helpers.ts";

const PRETTY = '{\n    "users": [\n        {"name": "a", "age": 1},\n        {"name": "b", "age": 2}\n    ],\n    "big": 9007199254740993\n}\n';

Deno.test("json_set inline handles nested creation, arrays, root replacement and errors", async () => {
  const created = await set({
    data: {},
    path: "a.b.0.c",
    value: 5,
    createParents: true,
  }) as AnyRecord;
  assert.equal(created.ok, true);
  assert.deepEqual(created.value, { a: { b: { "0": { c: 5 } } } });

  const missing = await set({ data: {}, path: "a.b", value: 1 }) as AnyRecord;
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "PATH_NOT_FOUND");

  const scalarParent = await set({
    data: { a: 1 },
    path: "a.b",
    value: 2,
    createParents: true,
  }) as AnyRecord;
  assert.equal(scalarParent.ok, false);
  assert.equal(scalarParent.error.code, "TYPE_MISMATCH");

  const append = await set({ data: { a: [1, 2] }, path: "a.2", value: 3, createParents: true }) as AnyRecord;
  assert.deepEqual(append.value, { a: [1, 2, 3] });

  const skip = await set({ data: { a: [1] }, path: "a.3", value: 3, createParents: true }) as AnyRecord;
  assert.equal(skip.ok, false);
  assert.equal(skip.error.code, "INDEX_OUT_OF_RANGE");

  const replaceIndex = await set({ data: { a: [1, 2] }, path: "a.0", value: 9 }) as AnyRecord;
  assert.deepEqual(replaceIndex.value, { a: [9, 2] });

  const replaceRoot = await set({ data: { a: 1 }, path: "", value: [1, 2] }) as AnyRecord;
  assert.deepEqual(replaceRoot.value, [1, 2]);
  assert.equal(replaceRoot.path, "");

  const exact = await set({
    data: { a: 1 },
    path: "n",
    valueJson: "9007199254740993",
  }) as AnyRecord;
  assert.equal(exact.ok, true);

  const both = await set({ data: {}, path: "n", value: 1, valueJson: "2" }) as AnyRecord;
  assert.equal(both.ok, false);
  assert.equal(both.error.code, "INVALID_INPUT");

  const missingPath = await set({ data: {}, value: 1 }) as AnyRecord;
  assert.equal(missingPath.ok, false);
  assert.equal(missingPath.error.code, "INVALID_INPUT");
});

Deno.test("json_set on a file preserves untouched formatting and number lexemes", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "data.json", PRETTY);

    const updated = await set({
      file: "data.json",
      path: "users.1.age",
      value: 99,
      outputPath: "data.json",
    }) as AnyRecord;
    assert.equal(updated.ok, true);
    assert.equal(updated.changed, true);
    assert.equal(updated.target.inPlace, true);
    const after = readProjectFile(root, "data.json");
    assert.equal(
      after,
      '{\n    "users": [\n        {"name": "a", "age": 1},\n        {"name": "b", "age": 99}\n    ],\n    "big": 9007199254740993\n}\n',
    );
    assert.equal((await validate({ file: "data.json" }) as AnyRecord).valid, true);

    const appended = await set({
      file: "data.json",
      path: "users.2",
      value: { name: "c", age: 3 },
      createParents: true,
      outputPath: "data.json",
    }) as AnyRecord;
    assert.equal(appended.ok, true);
    const parsed = JSON.parse(readProjectFile(root, "data.json"));
    assert.equal(parsed.users.length, 3);
    assert.deepEqual(parsed.users[2], { name: "c", age: 3 });
    assert.ok(readProjectFile(root, "data.json").includes("9007199254740993"));
  });
});

Deno.test("json_set createParents wraps missing objects and appends arrays in files", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "data.json", '{\n  "a": {"x": 1},\n  "arr": [10],\n  "big": 9007199254740993\n}\n');

    const nested = await set({
      file: "data.json",
      path: "a.b.c",
      value: true,
      createParents: true,
      outputPath: "copy.json",
    }) as AnyRecord;
    assert.equal(nested.ok, true);
    assert.equal(nested.target.inPlace, false);
    assert.deepEqual(JSON.parse(readProjectFile(root, "copy.json")), {
      a: { x: 1, b: { c: true } },
      arr: [10],
      big: 9007199254740993,
    });
    assert.ok(readProjectFile(root, "copy.json").includes("9007199254740993"));
    // Original untouched because a different outputPath was used.
    assert.equal(readProjectFile(root, "data.json"), '{\n  "a": {"x": 1},\n  "arr": [10],\n  "big": 9007199254740993\n}\n');

    await set({
      file: "copy.json",
      path: "arr.1",
      value: 20,
      createParents: true,
      outputPath: "copy.json",
    });
    assert.deepEqual(JSON.parse(readProjectFile(root, "copy.json")).arr, [10, 20]);
  });
});

Deno.test("json_set file contract: output required, overwrite, dryRun and expectedSha256", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "a.json", '{"x": 1}');
    writeProjectFile(root, "existing.json", '{"keep": true}');

    const noOutput = await set({ file: "a.json", path: "x", value: 2 }) as AnyRecord;
    assert.equal(noOutput.ok, false);
    assert.equal(noOutput.error.code, "INVALID_INPUT");

    const noOverwrite = await set({
      file: "a.json",
      path: "x",
      value: 2,
      outputPath: "existing.json",
    }) as AnyRecord;
    assert.equal(noOverwrite.ok, false);
    assert.equal(noOverwrite.error.code, "OUTPUT_EXISTS");
    assert.equal(readProjectFile(root, "existing.json"), '{"keep": true}');
    assert.equal(readProjectFile(root, "a.json"), '{"x": 1}');

    const overwrite = await set({
      file: "a.json",
      path: "x",
      value: 2,
      outputPath: "existing.json",
      overwrite: true,
    }) as AnyRecord;
    assert.equal(overwrite.ok, true);
    assert.equal(readProjectFile(root, "existing.json"), '{"x": 2}');

    const revision = (await validate({ file: "a.json" }) as AnyRecord).file.sha256;
    const dry = await set({
      file: "a.json",
      path: "x",
      value: 3,
      outputPath: "a.json",
      dryRun: true,
      expectedSha256: revision,
    }) as AnyRecord;
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(readProjectFile(root, "a.json"), '{"x": 1}');

    const stale = await set({
      file: "a.json",
      path: "x",
      value: 3,
      outputPath: "a.json",
      expectedSha256: "0".repeat(64),
    }) as AnyRecord;
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "CONTENT_HASH_MISMATCH");
    assert.equal(readProjectFile(root, "a.json"), '{"x": 1}');

    const ok = await set({
      file: "a.json",
      path: "x",
      value: 3,
      outputPath: "a.json",
      expectedSha256: revision,
    }) as AnyRecord;
    assert.equal(ok.ok, true);
    assert.equal(readProjectFile(root, "a.json"), '{"x": 3}');

    writeProjectFile(root, "invalid.json", '{"x": 1,}');
    const invalid = await set({ file: "invalid.json", path: "x", value: 2, outputPath: "invalid.json" }) as AnyRecord;
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error.code, "INVALID_JSON");
    assert.equal(readProjectFile(root, "invalid.json"), '{"x": 1,}');
  });
});

Deno.test("json_remove inline handles arrays, ignoreMissing, overlaps and root", async () => {
  const removed = await remove({
    data: { a: [1, 2, 3], b: { c: 1, d: 2 } },
    paths: ["a.0", "a.2", "b.c"],
  }) as AnyRecord;
  assert.equal(removed.ok, true);
  assert.deepEqual(removed.value, { a: [2], b: { d: 2 } });
  assert.deepEqual(removed.removed, ["/a/0", "/a/2", "/b/c"]);

  const ignored = await remove({
    data: { a: 1 },
    paths: ["a", "missing"],
    ignoreMissing: true,
  }) as AnyRecord;
  assert.equal(ignored.ok, true);
  assert.deepEqual(ignored.value, {});
  assert.deepEqual(ignored.missing, ["/missing"]);

  const emptied = await remove({ data: [1, 2, 3], paths: ["0", "1", "2"] }) as AnyRecord;
  assert.deepEqual(emptied.value, []);

  const overlap = await remove({ data: { a: { b: 1 } }, paths: ["a", "a.b"] }) as AnyRecord;
  assert.equal(overlap.ok, false);
  assert.equal(overlap.error.code, "PATCH_CONFLICT");

  const root = await remove({ data: { a: 1 }, paths: [""] }) as AnyRecord;
  assert.equal(root.ok, false);
  assert.equal(root.error.code, "CANNOT_REMOVE_ROOT");

  const missing = await remove({ data: { a: 1 }, paths: ["b"] }) as AnyRecord;
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "PATH_NOT_FOUND");
});

Deno.test("json_remove on files removes clean comma runs and preserves untouched bytes", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "data.json", PRETTY);
    const removed = await remove({
      file: "data.json",
      paths: ["users.0", "users.2"],
      ignoreMissing: true,
      outputPath: "data.json",
    }) as AnyRecord;
    assert.equal(removed.ok, true);
    assert.deepEqual(removed.removed, ["/users/0"]);
    assert.deepEqual(removed.missing, ["/users/2"]);
    assert.equal(
      readProjectFile(root, "data.json"),
      '{\n    "users": [\n        {"name": "b", "age": 2}\n    ],\n    "big": 9007199254740993\n}\n',
    );
    assert.equal((await validate({ file: "data.json" }) as AnyRecord).valid, true);

    writeProjectFile(root, "middle.json", '{"arr": [1, 2, 3, 4, 5], "keep": 7}');
    await remove({ file: "middle.json", paths: ["arr.1", "arr.2"], outputPath: "middle.json" });
    assert.equal(readProjectFile(root, "middle.json"), '{"arr": [1, 4, 5], "keep": 7}');

    writeProjectFile(root, "first.json", '{"arr": [1, 2, 3], "keep": 7}');
    await remove({ file: "first.json", paths: ["arr.0"], outputPath: "first.json" });
    assert.equal(readProjectFile(root, "first.json"), '{"arr": [2, 3], "keep": 7}');

    writeProjectFile(root, "last.json", '{"arr": [1, 2, 3], "keep": 7}');
    await remove({ file: "last.json", paths: ["arr.2"], outputPath: "last.json" });
    assert.equal(readProjectFile(root, "last.json"), '{"arr": [1, 2], "keep": 7}');

    writeProjectFile(root, "all.json", '{\n  "arr": [\n    1,\n    2\n  ],\n  "obj": {"a": 1}\n}');
    await remove({ file: "all.json", paths: ["arr.0", "arr.1", "obj.a"], outputPath: "all.json" });
    assert.equal(readProjectFile(root, "all.json"), '{\n  "arr": [],\n  "obj": {}\n}');

    writeProjectFile(root, "atomic.json", '{"a": 1, "b": 2}');
    const failed = await remove({
      file: "atomic.json",
      paths: ["a", "missing"],
      outputPath: "atomic.json",
    }) as AnyRecord;
    assert.equal(failed.ok, false);
    assert.equal(failed.error.code, "PATH_NOT_FOUND");
    assert.equal(readProjectFile(root, "atomic.json"), '{"a": 1, "b": 2}');

    const dry = await remove({ file: "atomic.json", paths: ["a"], outputPath: "atomic.json", dryRun: true }) as AnyRecord;
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(readProjectFile(root, "atomic.json"), '{"a": 1, "b": 2}');
  });
});

Deno.test("json_patch inline applies RFC 6902 operations sequentially", async () => {
  const result = await patch({
    data: { a: [1, 2], obj: { x: 1 }, from: "hello" },
    operations: [
      { op: "test", path: "obj.x", value: 1.0 },
      { op: "add", path: "a.1", value: 9 },
      { op: "add", path: "a.-", value: 10 },
      { op: "add", path: "obj.y", value: { z: 5 } },
      { op: "replace", path: "/obj/x", value: 2 },
      { op: "copy", from: "from", path: "copied" },
      { op: "move", from: "from", path: "obj.moved" },
      { op: "remove", path: "a.0" },
    ],
  }) as AnyRecord;
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.deepEqual(result.value, {
    a: [9, 2, 10],
    obj: { x: 2, y: { z: 5 }, moved: "hello" },
    copied: "hello",
  });

  const rootAdd = await patch({
    data: { a: 1 },
    operations: [{ op: "add", path: "", value: [1, 2] }],
  }) as AnyRecord;
  assert.deepEqual(rootAdd.value, [1, 2]);

  const rootReplace = await patch({
    data: { a: 1 },
    operations: [{ op: "replace", path: [], value: "x" }],
  }) as AnyRecord;
  assert.equal(rootReplace.value, "x");

  const testOnly = await patch({
    data: { a: 1 },
    operations: [{ op: "test", path: "a", value: 1 }],
  }) as AnyRecord;
  assert.equal(testOnly.changed, false);
  assert.deepEqual(testOnly.value, { a: 1 });

  const failedTest = await patch({
    data: { a: 1 },
    operations: [{ op: "replace", path: "a", value: 2 }, { op: "test", path: "a", value: 1 }],
  }) as AnyRecord;
  assert.equal(failedTest.ok, false);
  assert.equal(failedTest.error.code, "TEST_FAILED");
  assert.equal(failedTest.error.details.operation, 2);

  const moveConflict = await patch({
    data: { a: { b: 1 } },
    operations: [{ op: "move", from: "a", path: "a.b.c" }],
  }) as AnyRecord;
  assert.equal(moveConflict.ok, false);
  assert.equal(moveConflict.error.code, "PATCH_CONFLICT");

  const removeRoot = await patch({
    data: { a: 1 },
    operations: [{ op: "remove", path: "" }],
  }) as AnyRecord;
  assert.equal(removeRoot.ok, false);
  assert.equal(removeRoot.error.code, "CANNOT_REMOVE_ROOT");

  const arrayAdd = await patch({
    data: { a: [1, 2] },
    operations: [{ op: "add", path: "a.1", value: 5 }],
  }) as AnyRecord;
  assert.deepEqual(arrayAdd.value, { a: [1, 5, 2] });

  const sameMove = await patch({
    data: { a: 1 },
    operations: [{ op: "move", from: "a", path: "a" }],
  }) as AnyRecord;
  assert.equal(sameMove.changed, false);

  const badShape = await patch({
    data: { a: 1 },
    operations: [{ op: "remove", path: "a", value: 2 }],
  }) as AnyRecord;
  assert.equal(badShape.ok, false);
  assert.equal(badShape.error.code, "INVALID_INPUT");
});

Deno.test("json_patch on files validates atomically, supports copy/move/root and leaves no temp dirs", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "data.json", '{\n  "a": [1, 2, 3],\n  "b": {},\n  "big": 9007199254740993\n}\n');

    const result = await patch({
      file: "data.json",
      operations: [
        { op: "test", path: "a.0", value: 1 },
        { op: "add", path: "a.1", value: 9 },
        { op: "move", from: "a.0", path: "b.first" },
        { op: "copy", from: "b", path: "c" },
        { op: "replace", path: "b.first", value: 1 },
        { op: "remove", path: "a.0" },
        { op: "add", path: "d", valueJson: "9007199254740993" },
        { op: "add", path: "a.-", value: 7 },
      ],
      outputPath: "data.json",
    }) as AnyRecord;
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.changed, true);
    const after = JSON.parse(readProjectFile(root, "data.json"));
    assert.deepEqual(after.c, { first: 1 });
    assert.deepEqual(after.b, { first: 1 });
    assert.deepEqual(after.a, [2, 3, 7]);
    assert.equal(readProjectFile(root, "data.json").includes('"d": 9007199254740993'), true);
    assert.equal(readProjectFile(root, "data.json").includes('"big": 9007199254740993'), true);
    assert.equal((await validate({ file: "data.json" }) as AnyRecord).valid, true);

    writeProjectFile(root, "atomic.json", '{\n  "a": 1,\n  "b": 2\n}\n');
    const before = readProjectFile(root, "atomic.json");
    const failed = await patch({
      file: "atomic.json",
      operations: [
        { op: "replace", path: "a", value: 99 },
        { op: "remove", path: "missing" },
      ],
      outputPath: "atomic.json",
    }) as AnyRecord;
    assert.equal(failed.ok, false);
    assert.equal(failed.error.code, "PATH_NOT_FOUND");
    assert.equal(failed.error.details.operation, 2);
    assert.equal(readProjectFile(root, "atomic.json"), before);
    const leftovers = Array.from(Deno.readDirSync(root)).filter((e) => e.name.startsWith(".json-toolkit-patch-"));
    assert.equal(leftovers.length, 0);

    const dry = await patch({
      file: "atomic.json",
      operations: [{ op: "replace", path: "a", value: 5 }],
      outputPath: "atomic.json",
      dryRun: true,
    }) as AnyRecord;
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(readProjectFile(root, "atomic.json"), before);

    const revision = (await validate({ file: "atomic.json" }) as AnyRecord).file.sha256;
    const stale = await patch({
      file: "atomic.json",
      operations: [{ op: "replace", path: "a", value: 5 }],
      outputPath: "atomic.json",
      expectedSha256: "f".repeat(64),
    }) as AnyRecord;
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "CONTENT_HASH_MISMATCH");
    assert.equal(readProjectFile(root, "atomic.json"), before);

    const ok = await patch({
      file: "atomic.json",
      operations: [{ op: "replace", path: "a", value: 5 }],
      outputPath: "atomic.json",
      expectedSha256: revision,
    }) as AnyRecord;
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(readProjectFile(root, "atomic.json"), '{\n  "a": 5,\n  "b": 2\n}\n');
  });
});

Deno.test("json_patch supports root replacement/add and test-only no-op on files", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "a.json", '{"x": 1}');
    const testOnly = await patch({
      file: "a.json",
      operations: [{ op: "test", path: "x", value: 1 }],
      outputPath: "a.json",
    }) as AnyRecord;
    assert.equal(testOnly.ok, true);
    assert.equal(testOnly.changed, false);
    assert.equal(readProjectFile(root, "a.json"), '{"x": 1}');

    const rootRemove = await patch({
      file: "a.json",
      operations: [{ op: "remove", path: "" }],
      outputPath: "a.json",
    }) as AnyRecord;
    assert.equal(rootRemove.ok, false);
    assert.equal(rootRemove.error.code, "CANNOT_REMOVE_ROOT");
    assert.equal(readProjectFile(root, "a.json"), '{"x": 1}');

    const rootAdd = await patch({
      file: "a.json",
      operations: [{ op: "add", path: "", value: { y: 2 } }],
      outputPath: "a.json",
    }) as AnyRecord;
    assert.equal(rootAdd.ok, true);
    assert.deepEqual(JSON.parse(readProjectFile(root, "a.json")), { y: 2 });

    const copyRoot = await patch({
      file: "a.json",
      operations: [
        { op: "add", path: "nested", value: {} },
        { op: "copy", from: "", path: "nested.copy" },
      ],
      outputPath: "a.json",
    }) as AnyRecord;
    assert.equal(copyRoot.ok, true, JSON.stringify(copyRoot));
    // copy takes a snapshot of the whole current document (including "nested": {}).
    assert.deepEqual(JSON.parse(readProjectFile(root, "a.json")), {
      y: 2,
      nested: { copy: { y: 2, nested: {} } },
    });
  });
});
