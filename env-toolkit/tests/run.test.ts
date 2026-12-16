import assert from "node:assert/strict";
import { base64Encode } from "../shared/redact.ts";
import { toolHandler as runTool } from "../tools/run.ts";
import {
  type AnyRecord,
  callTool,
  readProjectFile,
  withTempProject,
  writeProjectFile,
} from "./helpers.ts";

const envRun = (args: AnyRecord = {}) => callTool(runTool, args);

const SECRET = "s3cr3t/value with space";
const ENV_FIXTURE = [
  `API_SECRET="${SECRET}"`,
  "EMPTY_SECRET=",
  "DEBUG_MODE=true",
  "API_URL=https://example.test/api",
  "",
].join("\n");

function denoEval(code: string, ...args: string[]): string[] {
  return [Deno.execPath(), "eval", "--allow-env", code, ...args];
}

function assertNoSecret(result: AnyRecord): void {
  const text = JSON.stringify(result);
  assert.ok(!text.includes(SECRET), "response leaked the raw secret");
  assert.ok(
    !text.includes(encodeURIComponent(SECRET)),
    "response leaked the url-encoded secret",
  );
  assert.ok(
    !text.includes(base64Encode(SECRET)),
    "response leaked the base64 secret",
  );
  assert.ok(
    !text.includes(base64Encode("alice:" + SECRET)),
    "response leaked Basic auth",
  );
}

Deno.test("env_run injects env vars, redacts output and isolates parent env", async () => {
  Deno.env.set("PARENT_ONLY_LEAK", "parent-secret-value");
  try {
    await withTempProject(async (root) => {
      writeProjectFile(root, ".env", ENV_FIXTURE);
      const code = [
        'const s = Deno.env.get("API_SECRET");',
        'console.log("raw=" + s);',
        'console.log("enc=" + encodeURIComponent(s));',
        'console.log("b64=" + btoa(s));',
        'console.log("basic=" + btoa("alice:" + s));',
        'console.log("public=" + Deno.env.get("DEBUG_MODE") + " " + Deno.env.get("API_URL"));',
        'console.log("parent=" + Deno.env.get("PARENT_ONLY_LEAK"));',
      ].join("\n");
      const result = await envRun({ argv: denoEval(code) });
      assert.equal(result.ok, true);
      assert.equal(result.success, true);
      assert.equal(result.exitCode, 0);
      assert.equal(result.cwd, ".");
      assert.equal(result.file.path, ".env");
      assert.ok(result.stdout.includes("raw=[REDACTED]"));
      assert.ok(result.stdout.includes("enc=[REDACTED]"));
      assert.ok(result.stdout.includes("b64=[REDACTED]"));
      assert.ok(result.stdout.includes("basic=[REDACTED]"));
      assert.ok(result.stdout.includes("public=true https://example.test/api"));
      assert.ok(result.stdout.includes("parent=undefined"));
      assert.ok(!result.stdout.includes("parent-secret-value"));
      assertNoSecret(result);
      assert.deepEqual(result.usedVariables, []);

      const audit = readProjectFile(root, ".env-audit.jsonl");
      assert.ok(audit.includes('"tool":"env_run"'));
      assertNoSecret({ ok: true, audit });
    });
  } finally {
    Deno.env.delete("PARENT_ONLY_LEAK");
  }
});

Deno.test("env_run expands placeholders, masks previews and supports $$", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    const code =
      "console.log(Deno.args[0]); console.log(Deno.args[1]); console.log(Deno.args[2]);";
    const result = await envRun({
      argv: denoEval(
        code,
        "Authorization: Bearer $API_SECRET",
        "url=${API_URL}",
        "cost:$$5",
      ),
    });
    assert.equal(result.ok, true);
    assert.equal(result.success, true);
    const lines = result.stdout.trim().split("\n");
    assert.equal(lines[0], "Authorization: Bearer [REDACTED]");
    assert.equal(lines[1], "url=https://example.test/api");
    assert.equal(lines[2], "cost:$5");
    assert.deepEqual(result.command, [
      Deno.execPath(),
      "eval",
      "--allow-env",
      code,
      "Authorization: Bearer [REDACTED]",
      "url=https://example.test/api",
      "cost:$5",
    ]);
    assert.deepEqual(
      new Set(result.usedVariables),
      new Set(["API_SECRET", "API_URL"]),
    );
    assert.ok(!JSON.stringify(result).includes(SECRET));
  });
});

Deno.test("env_run reports placeholder errors without leaking secrets", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    const missing = await envRun({ argv: ["echo", "$MISSING_VAR"] });
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "VARIABLE_NOT_FOUND");

    const empty = await envRun({ argv: ["echo", "$EMPTY_SECRET"] });
    assert.equal(empty.ok, false);
    assert.equal(empty.error.code, "VARIABLE_EMPTY");

    const invalid = await envRun({ argv: ["echo", "${BAD-NAME}"] });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error.code, "INVALID_PLACEHOLDER");

    assertNoSecret(missing);
    assertNoSecret(empty);
    assertNoSecret(invalid);
  });
});

Deno.test("env_run preserves non-zero exit codes and redacts stderr", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    const code =
      'console.error("err " + Deno.env.get("API_SECRET")); Deno.exit(3);';
    const result = await envRun({ argv: denoEval(code) });
    assert.equal(result.ok, true);
    assert.equal(result.success, false);
    assert.equal(result.exitCode, 3);
    assert.equal(result.stderr.trim(), "err [REDACTED]");
    assertNoSecret(result);
  });
});

Deno.test("env_run truncates after redaction and never leaks secrets beyond the cut", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);

    const early = await envRun({
      argv: denoEval(
        'console.log(Deno.env.get("API_SECRET") + " " + "x".repeat(2000));',
      ),
      maxOutputBytes: 256,
    });
    assert.equal(early.ok, true);
    assert.equal(early.stdoutTruncated, true);
    assert.ok(early.stdout.startsWith("[REDACTED]"));
    assertNoSecret(early);

    const late = await envRun({
      argv: denoEval(
        'console.log("x".repeat(1000) + " " + Deno.env.get("API_SECRET"));',
      ),
      maxOutputBytes: 256,
    });
    assert.equal(late.ok, true);
    assert.equal(late.stdoutTruncated, true);
    assert.ok(late.stdout.length <= 256);
    assertNoSecret(late);
  });
});

Deno.test("env_run enforces timeout and returns a redacted error", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    const result = await envRun({
      argv: denoEval(
        'console.log(Deno.env.get("API_SECRET")); setTimeout(() => {}, 10000);',
      ),
      timeoutMs: 300,
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "COMMAND_TIMEOUT");
    assertNoSecret(result);
  });
});

Deno.test("env_run handles stdin placeholders", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    const code =
      'const text = await new Response(Deno.stdin.readable).text(); console.log("in=" + text);';
    const result = await envRun({
      argv: denoEval(code),
      stdin: "token=${API_SECRET}",
    });
    assert.equal(result.ok, true);
    assert.equal(result.success, true);
    assert.equal(result.stdout.trim(), "in=token=[REDACTED]");
    assertNoSecret(result);
  });
});

Deno.test("env_run resolves cwd inside the project and rejects outside cwd", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    Deno.mkdirSync(`${root}/sub`);
    const code =
      'console.log(Deno.cwd().replaceAll("\\\\", "/").split("/").pop());';
    const result = await envRun({ argv: denoEval(code), cwd: "sub" });
    assert.equal(result.ok, true);
    assert.equal(result.cwd, "sub");
    assert.equal(result.stdout.trim(), "sub");

    const outside = await envRun({ argv: denoEval(code), cwd: ".." });
    assert.equal(outside.ok, false);
    assert.equal(outside.error.code, "PATH_OUTSIDE_PROJECT");
  });
});

Deno.test("env_run reports missing executable and missing env file", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, ".env", ENV_FIXTURE);
    const notFound = await envRun({
      argv: ["definitely-not-a-real-executable-xyz"],
    });
    assert.equal(notFound.ok, false);
    assert.ok(
      ["EXECUTABLE_NOT_FOUND", "EXECUTION_FAILED"].includes(
        notFound.error.code,
      ),
      `unexpected code ${notFound.error.code}`,
    );

    const missingFile = await envRun({
      file: ".env.nope",
      argv: ["echo", "hi"],
    });
    assert.equal(missingFile.ok, false);
    assert.equal(missingFile.error.code, "FILE_NOT_FOUND");
  });
});
