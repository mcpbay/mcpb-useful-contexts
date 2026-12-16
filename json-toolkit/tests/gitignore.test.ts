import assert from "node:assert/strict";
import { toolHandler as convert } from "../tools/convert.ts";
import { toolHandler as format } from "../tools/format.ts";
import { toolHandler as patch } from "../tools/patch.ts";
import { toolHandler as read } from "../tools/read.ts";
import { toolHandler as set } from "../tools/set.ts";
import { toolHandler as validate } from "../tools/validate.ts";
import {
  type AnyRecord,
  readProjectFile,
  withTempProject,
  writeProjectFile,
} from "./helpers.ts";

Deno.test("files matched by .gitignore are refused for reads and writes", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".gitignore", [
      "ignored/",
      "*.secret.json",
      "!keep.secret.json",
      "pkg/private.json",
    ].join("\n") + "\n");
    writeProjectFile(root, "pkg/.gitignore", "*.tmp\n");
    writeProjectFile(root, "data/config.json", '{"a":1}');
    writeProjectFile(root, "ignored/secret.json", '{"a":1}');
    writeProjectFile(root, "app.secret.json", '{"a":1}');
    writeProjectFile(root, "keep.secret.json", '{"a":1}');
    writeProjectFile(root, "pkg/private.json", '{"a":1}');
    writeProjectFile(root, "pkg/ok.json", '{"a":1}');
    writeProjectFile(root, "pkg/cache.tmp", '{"a":1}');

    for (const file of [
      "ignored/secret.json",
      "app.secret.json",
      "pkg/private.json",
      "pkg/cache.tmp",
    ]) {
      const readIgnored = await read({ file, path: "" }) as AnyRecord;
      assert.equal(readIgnored.ok, false, file);
      assert.equal(readIgnored.error.code, "GITIGNORED_PATH", file);

      const validateIgnored = await validate({ file }) as AnyRecord;
      assert.equal(validateIgnored.ok, false, file);
      assert.equal(validateIgnored.error.code, "GITIGNORED_PATH", file);
    }

    const allowedNegated = await read({ file: "keep.secret.json", path: "a" }) as AnyRecord;
    assert.equal(allowedNegated.ok, true);
    assert.equal(allowedNegated.value, 1);

    const allowedNested = await read({ file: "pkg/ok.json", path: "a" }) as AnyRecord;
    assert.equal(allowedNested.ok, true);
    assert.equal(allowedNested.value, 1);

    const convertIgnored = await convert({
      file: "app.secret.json",
      outputFormat: "yaml",
    }) as AnyRecord;
    assert.equal(convertIgnored.ok, false);
    assert.equal(convertIgnored.error.code, "GITIGNORED_PATH");

    const convertIgnoredOutput = await convert({
      data: { a: 1 },
      outputFormat: "json",
      outputPath: "ignored/output.json",
    }) as AnyRecord;
    assert.equal(convertIgnoredOutput.ok, false);
    assert.equal(convertIgnoredOutput.error.code, "GITIGNORED_PATH");

    const setIgnoredOutput = await set({
      data: { a: 1 },
      path: "",
      value: { a: 2 },
      outputPath: "ignored/new.json",
    }) as AnyRecord;
    assert.equal(setIgnoredOutput.ok, false);
    assert.equal(setIgnoredOutput.error.code, "GITIGNORED_PATH");

    const setIgnoredExisting = await set({
      file: "data/config.json",
      path: "a",
      value: 2,
      outputPath: "app.secret.json",
      overwrite: true,
    }) as AnyRecord;
    assert.equal(setIgnoredExisting.ok, false);
    assert.equal(setIgnoredExisting.error.code, "GITIGNORED_PATH");
    assert.equal(readProjectFile(root, "data/config.json"), '{"a":1}');
    assert.equal(readProjectFile(root, "app.secret.json"), '{"a":1}');

    const patchIgnoredOutput = await patch({
      file: "data/config.json",
      operations: [{ op: "replace", path: "a", value: 3 }],
      outputPath: "pkg/private.json",
      overwrite: true,
    }) as AnyRecord;
    assert.equal(patchIgnoredOutput.ok, false);
    assert.equal(patchIgnoredOutput.error.code, "GITIGNORED_PATH");

    const formatIgnoredOutput = await format({
      data: { a: 1 },
      mode: "pretty",
      outputPath: "app.secret.json",
      overwrite: true,
    }) as AnyRecord;
    assert.equal(formatIgnoredOutput.ok, false);
    assert.equal(formatIgnoredOutput.error.code, "GITIGNORED_PATH");

    const allowedWrite = await set({
      file: "data/config.json",
      path: "a",
      value: 2,
      outputPath: "data/config.json",
    }) as AnyRecord;
    assert.equal(allowedWrite.ok, true);
    assert.equal(readProjectFile(root, "data/config.json"), '{"a":2}');
  });
});
