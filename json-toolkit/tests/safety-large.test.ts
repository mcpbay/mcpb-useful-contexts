import assert from "node:assert/strict";
import { toolHandler as find } from "../tools/find.ts";
import { toolHandler as format } from "../tools/format.ts";
import { toolHandler as patch } from "../tools/patch.ts";
import { toolHandler as read } from "../tools/read.ts";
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

Deno.test("paths are confined to the project and writes refuse symlinks, directories and missing parents", async () => {
  const outsideDir = await Deno.makeTempDir({ prefix: "mcpb-json-toolkit-outside-" });
  const outsideFile = `${outsideDir}/outside.json`;
  Deno.writeTextFileSync(outsideFile, '{"secret": true}');
  try {
    await withTempProject(async (root) => {
      writeProjectFile(root, "inside.json", '{"a": 1}');

      for (const pathInput of [outsideFile, "../outside.json"]) {
        const readOutside = await read({ file: pathInput, path: "secret" }) as AnyRecord;
        assert.equal(readOutside.ok, false);
        assert.ok(["PATH_OUTSIDE_PROJECT", "FILE_NOT_FOUND"].includes(readOutside.error.code));
        const setOutside = await set({
          file: "inside.json",
          path: "a",
          value: 2,
          outputPath: pathInput,
          overwrite: true,
        }) as AnyRecord;
        assert.equal(setOutside.ok, false);
        assert.equal(setOutside.error.code, "PATH_OUTSIDE_PROJECT");
      }

      const missingDir = await set({
        file: "inside.json",
        path: "a",
        value: 2,
        outputPath: "missing-dir/out.json",
      }) as AnyRecord;
      assert.equal(missingDir.ok, false);
      assert.equal(missingDir.error.code, "DIRECTORY_NOT_FOUND");

      const directoryTarget = await set({
        file: "inside.json",
        path: "a",
        value: 2,
        outputPath: ".",
        overwrite: true,
      }) as AnyRecord;
      assert.equal(directoryTarget.ok, false);
      assert.ok(["INVALID_PATH", "NOT_A_FILE"].includes(directoryTarget.error.code));

      const readDirectory = await read({ file: ".", path: "" }) as AnyRecord;
      assert.equal(readDirectory.ok, false);
      assert.ok(["INVALID_PATH", "NOT_A_FILE"].includes(readDirectory.error.code));

      // Symlink creation can require elevated privileges on Windows; run when available.
      const linkInside = projectPath(root, "link-inside.json");
      const linkOutside = projectPath(root, "link-outside.json");
      let canSymlink = true;
      try {
        Deno.symlinkSync(projectPath(root, "inside.json"), linkInside, { type: "file" });
        Deno.symlinkSync(outsideFile, linkOutside, { type: "file" });
      } catch {
        canSymlink = false;
      }
      if (canSymlink) {
        const readLink = await read({ file: "link-inside.json", path: "a" }) as AnyRecord;
        assert.equal(readLink.ok, false);
        assert.equal(readLink.error.code, "SYMLINK_NOT_ALLOWED");

        const writeLink = await set({
          file: "inside.json",
          path: "a",
          value: 9,
          outputPath: "link-inside.json",
          overwrite: true,
        }) as AnyRecord;
        assert.equal(writeLink.ok, false);
        assert.equal(writeLink.error.code, "SYMLINK_NOT_ALLOWED");
        assert.equal(readProjectFile(root, "inside.json"), '{"a": 1}');
      }
    });
  } finally {
    try {
      await Deno.remove(outsideDir, { recursive: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

Deno.test("streaming tools operate on a multi-megabyte JSON file", async () => {
  await withTempProject(async (root) => {
    const count = 25_000;
    const parts = ['{"padding":"', "x".repeat(300_000), '","items":['];
    for (let i = 1; i < count; i++) parts.push(JSON.stringify({ id: i, tag: i % 2 === 0 ? "even" : "odd", value: i }), ",");
    parts.push(JSON.stringify({ id: 0, tag: "even", value: 0 }));
    parts.push('],"tail":{"big":9007199254740993,"last":"end"}}');
    writeProjectFile(root, "big.json", parts.join(""));
    const initialSize = Deno.statSync(projectPath(root, "big.json")).size;
    assert.ok(initialSize > 1_000_000);

    const firstPage = await read({
      file: "big.json",
      path: "items",
      limit: 3,
    }) as AnyRecord;
    assert.equal(firstPage.ok, true);
    assert.equal(firstPage.total, count);
    assert.equal(firstPage.returned, 3);
    assert.equal(firstPage.entries[0].index, 0);
    assert.ok(firstPage.nextCursor);

    const continued = await read({
      file: "big.json",
      path: "items",
      limit: 5,
      cursor: firstPage.nextCursor,
    }) as AnyRecord;
    assert.equal(continued.ok, true);
    assert.equal(continued.entries[0].index, 3);

    const lastEntryPage = await read({
      file: "big.json",
      path: "items",
      limit: 5,
      cursor: btoa(JSON.stringify({ v: 1, skip: 24_998 })),
    }) as AnyRecord;
    assert.equal(lastEntryPage.returned, 2);
    assert.equal(lastEntryPage.entries[0].index, 24_998);
    assert.equal(lastEntryPage.entries[1].index, 24_999);
    assert.equal(lastEntryPage.nextCursor, undefined);

    const firstId = await find({
      file: "big.json",
      key: "id",
      where: { equals: 0 },
      mode: "first",
    }) as AnyRecord;
    // Only the final array element has id 0.
    assert.equal(firstId.match.path, "/items/24999/id");

    const lastTag = await find({
      file: "big.json",
      key: "tag",
      where: { equals: "even" },
      mode: "last",
    }) as AnyRecord;
    assert.equal(lastTag.found, true);
    assert.equal(lastTag.match.value, "even");

    const evenCount = await find({
      file: "big.json",
      key: "tag",
      where: { equals: "even" },
      mode: "count",
    }) as AnyRecord;
    assert.equal(evenCount.count, 12_500);

    const updated = await set({
      file: "big.json",
      path: "items.12345.value",
      value: 777,
      outputPath: "big.json",
    }) as AnyRecord;
    assert.equal(updated.ok, true, JSON.stringify(updated));
    assert.ok((Deno.statSync(projectPath(root, "big.json")).size) > 1_000_000);
    assert.equal((await read({ file: "big.json", path: "items.12345.value" }) as AnyRecord).value, 777);
    assert.equal((await read({ file: "big.json", path: "padding", maxStringLength: 3 }) as AnyRecord).length, 300_000);
    assert.equal(readProjectFile(root, "big.json").includes('"value":777'), true);

    const removed = await remove({
      file: "big.json",
      paths: ["items.0", "items.24999"],
      outputPath: "big.json",
    }) as AnyRecord;
    assert.equal(removed.ok, true, JSON.stringify(removed));
    assert.equal((await read({ file: "big.json", path: "items", limit: 1 }) as AnyRecord).total, 24_998);
    assert.equal((await read({ file: "big.json", path: "items.24997.id" }) as AnyRecord).value, 24_999);
    assert.equal((await read({ file: "big.json", path: "items.0.id" }) as AnyRecord).value, 2);

    const patched = await patch({
      file: "big.json",
      operations: [
        { op: "test", path: "items.0.id", value: 2 },
        { op: "add", path: "items.-", value: { id: 25_000, tag: "even", value: 25_000 } },
        { op: "replace", path: "tail.last", value: "fin" },
      ],
      outputPath: "big.json",
    }) as AnyRecord;
    assert.equal(patched.ok, true, JSON.stringify(patched));
    assert.equal((await read({ file: "big.json", path: "items", limit: 1 }) as AnyRecord).total, 24_999);
    assert.equal((await read({ file: "big.json", path: "tail.last" }) as AnyRecord).value, "fin");
    assert.ok(readProjectFile(root, "big.json").includes('"big":9007199254740993'));

    const pretty = await format({
      file: "big.json",
      mode: "pretty",
      outputPath: "big-pretty.json",
    }) as AnyRecord;
    assert.equal(pretty.ok, true, JSON.stringify(pretty));
    assert.ok(pretty.target.bytesWritten > 2_000_000);
    assert.equal((await validate({ file: "big-pretty.json" }) as AnyRecord).valid, true);
    assert.equal((await read({ file: "big-pretty.json", path: "tail.big" }) as AnyRecord).value.raw, "9007199254740993");
    assert.equal((await read({ file: "big-pretty.json", path: "items.24998.value" }) as AnyRecord).value, 25_000);
  });
});
