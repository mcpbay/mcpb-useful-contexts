import assert from "node:assert/strict";
import {
  appendAssignment,
  encodeEnvValue,
  parseEnv,
  replaceEntryValue,
} from "../shared/envfile.ts";
import { ToolError } from "../shared/result.ts";

Deno.test("parseEnv parses comments, export, quotes, escapes and inline comments", () => {
  const text = [
    "# comment",
    "",
    "PLAIN=value",
    "export EXPORTED=yes",
    "SPACED = hello world ",
    "INLINE=abc#def",
    "COMMENTED=abc # trailing",
    "EMPTY=",
    "SINGLE='literal # not comment'",
    'DOUBLE="line1\\nline2\\t\\"quoted\\" \\\\ \\$"',
    "MULTILINE='first",
    "second'",
    "DUP=one",
    "DUP=two",
    "   # indented comment",
  ].join("\n");
  const parsed = parseEnv(text);
  assert.equal(parsed.map.get("PLAIN")?.value, "value");
  assert.equal(parsed.map.get("EXPORTED")?.value, "yes");
  assert.equal(parsed.map.get("SPACED")?.value, "hello world");
  assert.equal(parsed.map.get("INLINE")?.value, "abc#def");
  assert.equal(parsed.map.get("COMMENTED")?.value, "abc");
  assert.equal(parsed.map.get("EMPTY")?.value, "");
  assert.equal(parsed.map.get("SINGLE")?.value, "literal # not comment");
  assert.equal(parsed.map.get("DOUBLE")?.value, 'line1\nline2\t"quoted" \\ $');
  assert.equal(parsed.map.get("MULTILINE")?.value, "first\nsecond");
  assert.equal(parsed.map.get("DUP")?.value, "two");
  assert.deepEqual(parsed.duplicates, ["DUP"]);
  const multi = parsed.entries.find((e) => e.key === "MULTILINE")!;
  assert.equal(multi.line, 11);
  const dup = parsed.entries.filter((e) => e.key === "DUP");
  assert.deepEqual(dup.map((e) => e.line), [13, 14]);
});

Deno.test("parseEnv does not interpolate variables", () => {
  const parsed = parseEnv("PUBLIC=${SECRET_VALUE}\nOTHER=$HOME");
  assert.equal(parsed.map.get("PUBLIC")?.value, "${SECRET_VALUE}");
  assert.equal(parsed.map.get("OTHER")?.value, "$HOME");
});

Deno.test("parseEnv detects CRLF line endings and BOM", () => {
  const parsed = parseEnv("\uFEFFA=1\r\nB=2\r\n");
  assert.equal(parsed.bom, true);
  assert.equal(parsed.eol, "\r\n");
  assert.equal(parsed.map.get("A")?.value, "1");
  assert.equal(parsed.map.get("B")?.value, "2");
});

Deno.test("parseEnv errors never include secret values", () => {
  const unterminated = 'API_SECRET="super-secret-token-value\nPUBLIC=ok';
  let error1: unknown;
  try {
    parseEnv(unterminated);
  } catch (error) {
    error1 = error;
  }
  assert.ok(error1 instanceof ToolError);
  assert.equal(error1.code, "INVALID_ENV_SYNTAX");
  assert.ok(error1.message.includes("line 1"));
  assert.ok(!error1.message.includes("super-secret-token-value"));
  assert.ok(
    !JSON.stringify(error1.details).includes("super-secret-token-value"),
  );

  const invalidLine = "this is not valid API_SECRET=another-secret";
  let error2: unknown;
  try {
    parseEnv(invalidLine);
  } catch (error) {
    error2 = error;
  }
  assert.ok(error2 instanceof ToolError);
  assert.equal(error2.code, "INVALID_ENV_SYNTAX");
  assert.ok(!error2.message.includes("another-secret"));
});

Deno.test("encodeEnvValue round-trips arbitrary values", () => {
  const values = [
    "simple",
    "",
    "with spaces",
    "hash # inside",
    "quote\"and'single",
    "back\\slash",
    "line1\nline2\r\nline3\tend",
    "$NOT_EXPANDED ${ALSO_LITERAL}",
    "unicode-áéíóú-🚀",
    "  leading and trailing  ",
  ];
  for (const value of values) {
    const text = `KEY=${encodeEnvValue(value)}\n`;
    const parsed = parseEnv(text);
    assert.equal(parsed.map.get("KEY")?.value, value);
  }
});

Deno.test("replaceEntryValue preserves surrounding content and comments", () => {
  const text = '# top\r\nexport KEY = "old"   # keep me\r\nOTHER=1\r\n';
  const parsed = parseEnv(text);
  const entry = parsed.map.get("KEY")!;
  const updated = replaceEntryValue(text, entry, encodeEnvValue("new value"));
  assert.equal(
    updated,
    '# top\r\nexport KEY = "new value"   # keep me\r\nOTHER=1\r\n',
  );
  assert.equal(parseEnv(updated).map.get("KEY")?.value, "new value");
});

Deno.test("appendAssignment adds newline only when needed and uses eol", () => {
  assert.equal(appendAssignment("A=1", "\n", "B", "2"), "A=1\nB=2\n");
  assert.equal(appendAssignment("A=1\r\n", "\r\n", "B", "2"), "A=1\r\nB=2\r\n");
  assert.equal(appendAssignment("", "\n", "A", "1"), "A=1\n");
});
