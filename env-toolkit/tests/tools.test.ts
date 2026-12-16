import assert from "node:assert/strict";
import { parseEnv } from "../shared/envfile.ts";
import { sha256Text } from "../shared/files.ts";
import { toolHandler as equalsTool } from "../tools/equals.ts";
import { toolHandler as getTool } from "../tools/get.ts";
import { toolHandler as keysTool } from "../tools/keys.ts";
import { toolHandler as setTool } from "../tools/set.ts";
import {
  type AnyRecord,
  callTool,
  readProjectFile,
  withTempProject,
  writeProjectFile,
} from "./helpers.ts";

const envKeys = (args: AnyRecord = {}) => callTool(keysTool, args);
const envGet = (args: AnyRecord = {}) => callTool(getTool, args);
const envEquals = (args: AnyRecord = {}) => callTool(equalsTool, args);
const envSet = (args: AnyRecord = {}) => callTool(setTool, args);

const ENV_FIXTURE = [
  "# app settings",
  "API_URL=https://example.test/api",
  "DEBUG_MODE=true",
  "EMPTY_FLAG=",
  "DB_SECRET=super-secret-db-password",
  'AUTH_SECRET_KEY="another secret value"',
  "export CLIENT_SECRET=client-secret-xyz",
  "",
].join("\n");

const SECRET_VALUES = [
  "super-secret-db-password",
  "another secret value",
  "client-secret-xyz",
];

function assertNoSecrets(result: AnyRecord): void {
  const text = JSON.stringify(result);
  for (const secret of SECRET_VALUES) {
    assert.ok(!text.includes(secret), `response leaked "${secret}"`);
  }
}

Deno.test("env_keys lists keys, classes and states without values", async () => {
  await withTempProject((root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    return envKeys({}).then((result) => {
      assert.equal(result.ok, true);
      assert.equal(result.file.path, ".env");
      assert.match(result.file.sha256, /^[0-9a-f]{64}$/);
      assert.equal(result.count, 6);
      const byKey = new Map<string, AnyRecord>(
        result.keys.map((entry: AnyRecord) => [entry.key, entry]),
      );
      assert.equal(byKey.get("API_URL")!.secret, false);
      assert.equal(byKey.get("API_URL")!.state, "set");
      assert.deepEqual(byKey.get("API_URL")!.lines, [2]);
      assert.equal(byKey.get("DEBUG_MODE")!.secret, false);
      assert.equal(byKey.get("EMPTY_FLAG")!.state, "empty");
      assert.equal(byKey.get("DB_SECRET")!.secret, true);
      assert.equal(byKey.get("AUTH_SECRET_KEY")!.secret, true);
      assert.equal(byKey.get("CLIENT_SECRET")!.secret, true);
      assertNoSecrets(result);
    });
  });
});

Deno.test("env_keys reports duplicates and comparison with another env file", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", `${ENV_FIXTURE}DUP=1\nDUP=2\n`);
    writeProjectFile(
      root,
      ".env.example",
      "API_URL=https://placeholder\nNEW_REQUIRED=\nNEW_SECRET=\nDEBUG_MODE=\nEMPTY_FLAG=\n",
    );
    const result = await envKeys({ compareTo: ".env.example" });
    assert.equal(result.ok, true);
    assert.deepEqual(result.duplicates, ["DUP"]);
    assert.equal(result.comparison.reference, ".env.example");
    assert.deepEqual(
      new Set(result.comparison.missing),
      new Set(["NEW_REQUIRED", "NEW_SECRET"]),
    );
    assert.ok(result.comparison.extra.includes("DB_SECRET"));
    assert.deepEqual(result.comparison.empty, ["EMPTY_FLAG"]);
    assertNoSecrets(result);
  });
});

Deno.test("env_get returns public values and refuses secret keys", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    const url = await envGet({ key: "API_URL" });
    assert.equal(url.ok, true);
    assert.equal(url.value, "https://example.test/api");
    assert.equal(url.secret, false);
    assert.equal(url.state, "set");

    const empty = await envGet({ key: "EMPTY_FLAG" });
    assert.equal(empty.ok, true);
    assert.equal(empty.value, "");
    assert.equal(empty.state, "empty");

    for (const key of ["DB_SECRET", "AUTH_SECRET_KEY", "CLIENT_SECRET"]) {
      const result = await envGet({ key });
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "SECRET_VALUE_PROTECTED");
      assertNoSecrets(result);
    }

    const missing = await envGet({ key: "MISSING_KEY" });
    assert.equal(missing.error.code, "KEY_NOT_FOUND");

    const invalid = await envGet({ key: "1INVALID" });
    assert.equal(invalid.error.code, "INVALID_KEY");
  });
});

Deno.test("env_equals compares non-secret keys and denies secret keys", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);

    const yes = await envEquals({ key: "DEBUG_MODE", expected: "true" });
    assert.equal(yes.ok, true);
    assert.equal(yes.equals, true);

    const no = await envEquals({ key: "DEBUG_MODE", expected: "false" });
    assert.equal(no.ok, true);
    assert.equal(no.equals, false);

    const guess = "guess-that-must-not-be-logged";
    await envEquals({ key: "API_URL", expected: guess });

    const denied = await envEquals({
      key: "DB_SECRET",
      expected: "super-secret-db-password",
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, "SECRET_COMPARISON_DENIED");
    assertNoSecrets(denied);

    const missing = await envEquals({ key: "NOPE", expected: "x" });
    assert.equal(missing.error.code, "KEY_NOT_FOUND");

    const audit = readProjectFile(root, ".env-audit.jsonl");
    assert.ok(!audit.includes(guess));
    assert.ok(!audit.includes("super-secret-db-password"));
    const lines = audit.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(lines.length, 3);
    assert.ok(
      lines.every((line) =>
        line.tool === "env_equals" && !("expected" in line)
      ),
    );
    assertNoSecrets({ ok: true, audit });
  });
});

Deno.test("env_set appends and updates public keys preserving formatting", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(
      root,
      ".env",
      "# header\r\nAPI_URL=https://example.test\r\n",
    );
    const appended = await envSet({ key: "LOG_LEVEL", value: "debug" });
    assert.equal(appended.ok, true);
    assert.equal(appended.action, "appended");
    assert.equal(appended.secret, false);
    assert.equal(appended.changed, true);
    assert.equal(
      readProjectFile(root, ".env"),
      "# header\r\nAPI_URL=https://example.test\r\nLOG_LEVEL=debug\r\n",
    );
    assert.equal(
      appended.file.sha256,
      sha256Text(readProjectFile(root, ".env")),
    );

    const updated = await envSet({
      key: "LOG_LEVEL",
      value: "info",
      expectedSha256: appended.file.sha256,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.action, "updated");
    assert.equal(updated.file.previousSha256, appended.file.sha256);
    assert.equal(
      readProjectFile(root, ".env"),
      "# header\r\nAPI_URL=https://example.test\r\nLOG_LEVEL=info\r\n",
    );

    writeProjectFile(
      root,
      ".env.local",
      '# c\r\nexport DEBUG_MODE = "true" # keep\r\n',
    );
    const preserved = await envSet({
      file: ".env.local",
      key: "DEBUG_MODE",
      value: "false",
    });
    assert.equal(preserved.ok, true);
    assert.equal(preserved.action, "updated");
    assert.equal(
      readProjectFile(root, ".env.local"),
      "# c\r\nexport DEBUG_MODE = false # keep\r\n",
    );

    const special = 'line1\n"quoted" # hash';
    await envSet({ key: "SPECIAL_PUBLIC", value: special });
    const read = await envGet({ key: "SPECIAL_PUBLIC" });
    assert.equal(read.value, special);
  });
});

Deno.test("env_set generates secrets without revealing values", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    const before = readProjectFile(root, ".env");

    const created = await envSet({
      key: "NEW_SECRET_TOKEN",
      generate: true,
      length: 40,
      alphabet: "base64url",
    });
    assert.equal(created.ok, true);
    assert.equal(created.secret, true);
    assert.equal(created.generated, true);
    assert.equal(created.action, "appended");
    assert.equal(created.length, 40);

    const after = readProjectFile(root, ".env");
    assert.ok(after.startsWith(before));
    const parsed = parseEnv(after);
    const value = parsed.map.get("NEW_SECRET_TOKEN")!.value;
    assert.equal(value.length, 40);
    assert.match(value, /^[A-Za-z0-9_-]+$/);
    assert.ok(!JSON.stringify(created).includes(value));

    const refreshed = await envKeys({});
    assert.ok(!JSON.stringify(refreshed).includes(value));

    const rotated = await envSet({
      key: "NEW_SECRET_TOKEN",
      generate: true,
      alphabet: "hex",
      length: 64,
      expectedSha256: refreshed.file.sha256,
    });
    assert.equal(rotated.ok, true);
    assert.equal(rotated.action, "updated");
    assert.equal(rotated.length, 64);
    const rotatedParsed = parseEnv(readProjectFile(root, ".env"));
    const rotatedValue = rotatedParsed.map.get("NEW_SECRET_TOKEN")!.value;
    assert.notEqual(rotatedValue, value);
    assert.match(rotatedValue, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(rotated).includes(rotatedValue));
    assert.equal(
      readProjectFile(root, ".env").trim().split("\n").length,
      after.trim().split("\n").length,
    );
  });
});

Deno.test("env_set rejects explicit secrets and enforces value/generate rules", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    const before = readProjectFile(root, ".env");

    const explicit = await envSet({
      key: "OTHER_SECRET",
      value: "leak-me-please",
    });
    assert.equal(explicit.ok, false);
    assert.equal(explicit.error.code, "SECRET_VALUE_NOT_ACCEPTED");
    assert.ok(!JSON.stringify(explicit).includes("leak-me-please"));

    const noGenerate = await envSet({ key: "OTHER_SECRET" });
    assert.equal(noGenerate.ok, false);
    assert.equal(noGenerate.error.code, "SECRET_REQUIRES_GENERATION");

    const ambiguous = await envSet({
      key: "PUBLIC_X",
      value: "a",
      generate: true,
    });
    assert.equal(ambiguous.error.code, "AMBIGUOUS_VALUE");

    const missing = await envSet({ key: "PUBLIC_X" });
    assert.equal(missing.error.code, "MISSING_VALUE");

    const nul = await envSet({ key: "PUBLIC_X", value: "a\u0000b" });
    assert.equal(nul.error.code, "INVALID_VALUE");

    const badKey = await envSet({ key: "BAD-KEY", value: "x" });
    assert.equal(badKey.error.code, "INVALID_KEY");

    assert.equal(readProjectFile(root, ".env"), before);
  });
});

Deno.test("env_set supports dryRun, expectedSha256 and rejects duplicates", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", "A=1\n");
    const dry = await envSet({ key: "B", value: "2", dryRun: true });
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(readProjectFile(root, ".env"), "A=1\n");
    const real = await envSet({ key: "B", value: "2" });
    assert.equal(real.file.sha256, dry.file.sha256);

    const stale = await envSet({
      key: "C",
      value: "3",
      expectedSha256: "0".repeat(64),
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "CONTENT_HASH_MISMATCH");
    assert.equal(readProjectFile(root, ".env"), "A=1\nB=2\n");

    const wrongFormat = await envSet({
      key: "C",
      value: "3",
      expectedSha256: "abc",
    });
    assert.equal(wrongFormat.error.code, "INVALID_INPUT");

    writeProjectFile(root, ".env", "DUP=1\nDUP=2\n");
    const dup = await envSet({ key: "DUP", value: "3" });
    assert.equal(dup.ok, false);
    assert.equal(dup.error.code, "DUPLICATE_KEY");
    assert.equal(readProjectFile(root, ".env"), "DUP=1\nDUP=2\n");
  });
});

Deno.test("env file paths are restricted to .env* inside the project", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", "A=1\n");
    Deno.mkdirSync(`${root}/config`);

    const local = await envSet({ file: ".env.local", key: "B", value: "2" });
    assert.equal(local.ok, true);
    assert.equal(local.file.path, ".env.local");
    assert.equal(readProjectFile(root, ".env.local"), "B=2\n");

    const nested = await envSet({
      file: "config/.env.test",
      key: "C",
      value: "3",
    });
    assert.equal(nested.ok, true);
    assert.equal(nested.file.path, "config/.env.test");

    const invalidName = await envKeys({ file: ".foo" });
    assert.equal(invalidName.error.code, "INVALID_ENV_FILE");

    const outside = await envKeys({ file: "../.env" });
    assert.equal(outside.error.code, "PATH_OUTSIDE_PROJECT");

    const absolute = await envKeys({ file: "C:/tmp/.env" });
    assert.equal(absolute.error.code, "INVALID_PATH");

    const missingDir = await envSet({
      file: "missing/.env",
      key: "A",
      value: "1",
    });
    assert.equal(missingDir.error.code, "DIRECTORY_NOT_FOUND");

    const missingFile = await envKeys({ file: ".env.production" });
    assert.equal(missingFile.error.code, "FILE_NOT_FOUND");
  });
});
