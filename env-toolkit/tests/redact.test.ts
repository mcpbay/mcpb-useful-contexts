import assert from "node:assert/strict";
import { isSecretKey } from "../shared/classify.ts";
import { parseEnv } from "../shared/envfile.ts";
import {
  base64Encode,
  collectSecretValues,
  redactText,
  redactValue,
  truncateUtf8,
} from "../shared/redact.ts";

Deno.test("isSecretKey applies the strict SECRET substring convention", () => {
  for (
    const key of [
      "SECRET",
      "SECRET_KEY",
      "MY_SECRET",
      "MY_SECRET_KEY",
      "CLIENT_SECRET",
      "secretToken",
      "prefix_Secret_suffix",
    ]
  ) {
    assert.equal(isSecretKey(key), true, `${key} should be secret`);
  }
  for (
    const key of [
      "DEBUG_MODE",
      "API_URL",
      "PASSWORD",
      "TOKEN",
      "API_KEY",
      "NODE_ENV",
    ]
  ) {
    assert.equal(isSecretKey(key), false, `${key} should be public`);
  }
});

Deno.test("collectSecretValues gathers non-empty secret values only", () => {
  const env = parseEnv(
    'API_SECRET="s3cr3t/value with space"\nEMPTY_SECRET=\nPUBLIC=ok\nAPI_SECRET="override"\n',
  );
  const values = collectSecretValues(env);
  assert.deepEqual(
    new Set(values),
    new Set(["s3cr3t/value with space", "override"]),
  );
});

Deno.test("redactText masks literal, url-encoded, json-escaped and base64 forms", () => {
  const secret = 's3cr3t/value with "quotes"\nline';
  const raw = `raw=${secret}`;
  const urlEncoded = `url=${encodeURIComponent(secret)}`;
  const urlTwice = `twice=${encodeURIComponent(encodeURIComponent(secret))}`;
  const jsonEscaped = `json=${JSON.stringify(secret).slice(1, -1)}`;
  const base64 = base64Encode(secret);
  const basicAuth = `Basic ${base64Encode("alice:" + secret)}`;
  const urlSafe = base64.replaceAll("+", "-").replaceAll("/", "_").replace(
    /=+$/,
    "",
  );
  const text = [
    raw,
    urlEncoded,
    urlTwice,
    jsonEscaped,
    base64,
    urlSafe,
    basicAuth,
  ].join("\n");
  const redacted = redactText(text, [secret]);
  assert.ok(!redacted.includes(secret));
  assert.ok(!redacted.includes(urlEncoded.slice(4)));
  assert.ok(!redacted.includes(jsonEscaped.slice(5)));
  assert.ok(!redacted.includes(base64));
  assert.ok(!redacted.includes(urlSafe));
  assert.ok(!redacted.includes(base64Encode("alice:" + secret)));
  assert.ok(redacted.includes("[REDACTED]"));
  assert.ok(redacted.includes("Basic [REDACTED]"));
});

Deno.test("redactText leaves unrelated text untouched", () => {
  const secret = "topsecret123";
  const text = "hello world\nstatus=200\nanother token";
  assert.equal(redactText(text, [secret]), text);
  assert.equal(redactText(text, []), text);
});

Deno.test("redactValue redacts nested strings", () => {
  const value = {
    ok: false,
    error: {
      message: "failed with s3cr3t-value",
      details: { args: ["x", "s3cr3t-value"] },
    },
  };
  const redacted = redactValue(value, ["s3cr3t-value"]);
  assert.ok(!JSON.stringify(redacted).includes("s3cr3t-value"));
  assert.equal(redacted.error.message, "failed with [REDACTED]");
  assert.equal(redacted.error.details.args[1], "[REDACTED]");
});

Deno.test("truncateUtf8 respects byte limits", () => {
  assert.deepEqual(truncateUtf8("hello", 10), {
    text: "hello",
    truncated: false,
  });
  const cut = truncateUtf8("hello world", 5);
  assert.equal(cut.text, "hello");
  assert.equal(cut.truncated, true);
  const multibyte = truncateUtf8("áéíóú", 4);
  assert.equal(multibyte.truncated, true);
  assert.ok(new TextEncoder().encode(multibyte.text).length <= 4);
});
