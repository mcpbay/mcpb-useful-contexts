import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as path from "node:path";
import { z } from "zod";
import { STORE_FILENAME } from "../shared/constants.ts";
import { toolHandler as defineTags } from "../tools/define-tags.ts";
import { toolMeta as defineTagsMeta } from "../tools/define-tags.ts";
import { toolHandler as deleteFileMetadata } from "../tools/delete-file-metadata.ts";
import { toolMeta as deleteFileMetadataMeta } from "../tools/delete-file-metadata.ts";
import { toolHandler as deleteTag } from "../tools/delete-tag.ts";
import { toolMeta as deleteTagMeta } from "../tools/delete-tag.ts";
import { toolHandler as getFileMetadata } from "../tools/get-file-metadata.ts";
import { toolMeta as getFileMetadataMeta } from "../tools/get-file-metadata.ts";
import { toolHandler as listTags } from "../tools/list-tags.ts";
import { toolMeta as listTagsMeta } from "../tools/list-tags.ts";
import { toolHandler as pruneFileMetadata } from "../tools/prune-file-metadata.ts";
import { toolMeta as pruneFileMetadataMeta } from "../tools/prune-file-metadata.ts";
import { toolHandler as renameTag } from "../tools/rename-tag.ts";
import { toolMeta as renameTagMeta } from "../tools/rename-tag.ts";
import { toolHandler as saveFileMetadata } from "../tools/save-file-metadata.ts";
import { toolMeta as saveFileMetadataMeta } from "../tools/save-file-metadata.ts";
import { toolHandler as searchFileMetadata } from "../tools/search-file-metadata.ts";
import { toolMeta as searchFileMetadataMeta } from "../tools/search-file-metadata.ts";

// deno-lint-ignore no-explicit-any
type AnyRecord = Record<string, any>;

async function withTempProject(
  fn: (root: string) => Promise<void> | void,
): Promise<void> {
  const originalCwd = Deno.cwd();
  const root = await Deno.makeTempDir({ prefix: "mcpb-file-metadata-test-" });
  Deno.chdir(root);

  try {
    await fn(root);
  } finally {
    Deno.chdir(originalCwd);

    try {
      await Deno.remove(root, { recursive: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

function projectPath(root: string, relativePath: string): string {
  return path.join(root, ...relativePath.split("/"));
}

function writeProjectFile(root: string, relativePath: string, content: string) {
  const absolute = projectPath(root, relativePath);
  Deno.mkdirSync(path.dirname(absolute), { recursive: true });
  Deno.writeTextFileSync(absolute, content);
}

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function readStoreText(root: string): string {
  return Deno.readTextFileSync(path.join(root, STORE_FILENAME));
}

function readStore(root: string): AnyRecord {
  return JSON.parse(readStoreText(root));
}

const TS_CONTENT = "export function hi(name: string) {\n  return `hi ${name}`;\n}\n";

Deno.test("get_file_metadata reports untracked, missing and invalid paths without creating the store", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "src/hello.ts", TS_CONTENT);

    const untracked = (await getFileMetadata({
      path: "src/hello.ts",
    })) as AnyRecord;

    assert.equal(untracked.ok, true);
    assert.equal(untracked.found, false);
    assert.equal(untracked.path, "src/hello.ts");
    assert.equal(untracked.current.exists, true);
    assert.equal(untracked.current.language, "typescript");
    assert.equal(untracked.current.lines, 3);
    assert.equal(untracked.current.size, TS_CONTENT.length);
    assert.equal(untracked.current.contentHash, sha256(TS_CONTENT));
    assert.ok(Array.isArray(untracked.hints) && untracked.hints.length > 0);
    assert.equal(
      await Deno.stat(path.join(root, STORE_FILENAME)).then(() => true, () =>
        false
      ),
      false,
    );

    const missing = (await getFileMetadata({
      path: "src/nope.ts",
    })) as AnyRecord;
    assert.equal(missing.ok, true);
    assert.equal(missing.found, false);
    assert.equal(missing.current.exists, false);

    const directory = (await getFileMetadata({ path: "src" })) as AnyRecord;
    assert.equal(directory.ok, false);
    assert.equal(directory.error.code, "NOT_A_FILE");

    const outside = (await getFileMetadata({
      path: "../outside.txt",
    })) as AnyRecord;
    assert.equal(outside.ok, false);
    assert.equal(outside.error.code, "PATH_OUTSIDE_PROJECT");

    const absoluteOutside = (await getFileMetadata({
      path: path.resolve(root, "..", "definitely-outside.txt"),
    })) as AnyRecord;
    assert.equal(absoluteOutside.ok, false);
    assert.equal(absoluteOutside.error.code, "PATH_OUTSIDE_PROJECT");

    const reserved = (await getFileMetadata({
      path: "file-metadata.json",
    })) as AnyRecord;
    assert.equal(reserved.ok, false);
    assert.equal(reserved.error.code, "RESERVED_PATH");

    const emptyPath = (await getFileMetadata({ path: "   " })) as AnyRecord;
    assert.equal(emptyPath.ok, false);
    assert.equal(emptyPath.error.code, "INVALID_INPUT");
  });
});

Deno.test("save_file_metadata enforces schema, strict tag vocabulary, hashing and idempotency", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "src/hello.ts", TS_CONTENT);

    const missingFields = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
    })) as AnyRecord;
    assert.equal(missingFields.ok, false);
    assert.equal(missingFields.error.code, "INVALID_METADATA");
    assert.ok(
      missingFields.error.details.issues.some((issue: AnyRecord) =>
        issue.field === "summary"
      ),
    );

    const emptySummary = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
      summary: "   ",
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(emptySummary.ok, false);
    assert.equal(emptySummary.error.code, "INVALID_METADATA");

    const undefinedTags = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
      summary: "Hello helpers.",
      symbols: [],
      tags: ["Auth"],
    })) as AnyRecord;
    assert.equal(undefinedTags.ok, false);
    assert.equal(undefinedTags.error.code, "UNDEFINED_TAGS");
    assert.deepEqual(undefinedTags.error.details.undefinedTags, ["auth"]);

    // No store must be created by failed saves.
    assert.equal(
      await Deno.stat(path.join(root, STORE_FILENAME)).then(() => true, () =>
        false
      ),
      false,
    );

    const defined = (await defineTags({
      tags: [
        { name: "Auth", description: " Authentication, sessions and tokens " },
        { name: "domain: auth", description: "Authentication business domain" },
        { name: "security", description: "Security-sensitive logic" },
      ],
    })) as AnyRecord;
    assert.equal(defined.ok, true);
    assert.deepEqual(defined.created, ["auth", "domain:auth", "security"]);
    assert.deepEqual(defined.updated, []);
    assert.deepEqual(defined.unchanged, []);

    const storeAfterDefine = readStoreText(root);
    assert.deepEqual(Object.keys(readStore(root).tags), [
      "auth",
      "domain:auth",
      "security",
    ]);

    const redefined = (await defineTags({
      tags: [
        { name: "auth", description: "Authentication, sessions and tokens" },
      ],
    })) as AnyRecord;
    assert.deepEqual(redefined.unchanged, ["auth"]);
    assert.equal(readStoreText(root), storeAfterDefine);

    const updatedDefinition = (await defineTags({
      tags: [{ name: "auth", description: "Updated description" }],
    })) as AnyRecord;
    assert.deepEqual(updatedDefinition.updated, ["auth"]);

    const saved = (await saveFileMetadata({
      path: "./src//hello.ts",
      kind: "code",
      summary: "  Greets a person by name.   Exports hi.  ",
      symbols: [
        { name: "hi", kind: "function", exported: true, extra: "ignored" },
      ],
      tags: ["domain: auth", "AUTH", "security", "auth"],
      description: "ignored legacy field",
      language: "ignored",
      expectedContentHash: sha256(TS_CONTENT),
    })) as AnyRecord;

    assert.equal(saved.ok, true);
    assert.equal(saved.status, "created");
    assert.equal(saved.path, "src/hello.ts");
    assert.equal(saved.metadata.summary, "Greets a person by name. Exports hi.");
    assert.deepEqual(saved.metadata.tags, ["auth", "domain:auth", "security"]);
    assert.deepEqual(saved.metadata.symbols, [
      { name: "hi", kind: "function", exported: true },
    ]);
    assert.equal(saved.metadata.language, "typescript");
    assert.equal(saved.metadata.contentHash, sha256(TS_CONTENT));
    assert.equal(saved.metadata.size, TS_CONTENT.length);
    assert.equal(saved.metadata.lines, 3);
    assert.ok(!("description" in saved.metadata));
    assert.equal(readStore(root).files["src/hello.ts"].language, "typescript");

    const storeAfterSave = readStoreText(root);

    const unchanged = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
      summary: "Greets a person by name. Exports hi.",
      symbols: [{ name: "hi", kind: "function", exported: true }],
      tags: ["auth", "domain:auth", "security"],
    })) as AnyRecord;
    assert.equal(unchanged.ok, true);
    assert.equal(unchanged.status, "unchanged");
    assert.equal(readStoreText(root), storeAfterSave);

    const hashMismatch = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
      summary: "Greets a person by name. Exports hi.",
      symbols: [{ name: "hi", kind: "function", exported: true }],
      tags: [],
      expectedContentHash: "0".repeat(64),
    })) as AnyRecord;
    assert.equal(hashMismatch.ok, false);
    assert.equal(hashMismatch.error.code, "CONTENT_HASH_MISMATCH");
    assert.equal(hashMismatch.error.details.actual, sha256(TS_CONTENT));
    assert.equal(readStoreText(root), storeAfterSave);

    const badHash = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
      summary: "x",
      symbols: [],
      tags: [],
      expectedContentHash: "not-a-hash",
    })) as AnyRecord;
    assert.equal(badHash.ok, false);
    assert.equal(badHash.error.code, "INVALID_INPUT");

    writeProjectFile(root, "src/hello.ts", `${TS_CONTENT}export const x = 1;\n`);

    const updated = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
      summary: "Greets a person by name. Exports hi and x.",
      symbols: [
        { name: "x", kind: "constant", exported: true },
        { name: "hi", kind: "function", exported: true },
      ],
      tags: ["auth"],
    })) as AnyRecord;

    assert.equal(updated.ok, true);
    assert.equal(updated.status, "updated");
    assert.equal(updated.metadata.createdAt, saved.metadata.createdAt);
    assert.equal(updated.metadata.contentHash, sha256(
      `${TS_CONTENT}export const x = 1;\n`,
    ));
    assert.deepEqual(updated.metadata.symbols.map((s: AnyRecord) => s.name), [
      "hi",
      "x",
    ]);

    const missingFile = (await saveFileMetadata({
      path: "src/nope.ts",
      kind: "code",
      summary: "x",
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(missingFile.ok, false);
    assert.equal(missingFile.error.code, "FILE_NOT_FOUND");

    const directory = (await saveFileMetadata({
      path: "src",
      kind: "code",
      summary: "x",
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(directory.ok, false);
    assert.equal(directory.error.code, "NOT_A_FILE");

    const reserved = (await saveFileMetadata({
      path: "file-metadata.json",
      kind: "data",
      summary: "x",
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(reserved.ok, false);
    assert.equal(reserved.error.code, "RESERVED_PATH");
  });
});

Deno.test("get_file_metadata reports fresh, stale and file_missing", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "src/hello.ts", TS_CONTENT);

    const saved = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
      summary: "Greets a person by name.",
      symbols: [{ name: "hi", kind: "function", exported: true }],
      tags: [],
    })) as AnyRecord;
    assert.equal(saved.ok, true);

    const fresh = (await getFileMetadata({
      path: "src/hello.ts",
    })) as AnyRecord;
    assert.equal(fresh.ok, true);
    assert.equal(fresh.found, true);
    assert.equal(fresh.freshness.status, "fresh");
    assert.equal(fresh.path, "src/hello.ts");
    assert.equal(fresh.metadata.summary, "Greets a person by name.");
    assert.equal(fresh.freshness.current.contentHash, sha256(TS_CONTENT));

    writeProjectFile(root, "src/hello.ts", `${TS_CONTENT}// changed\n`);

    const stale = (await getFileMetadata({
      path: "src/hello.ts",
    })) as AnyRecord;
    assert.equal(stale.ok, true);
    assert.equal(stale.freshness.status, "stale");
    assert.equal(
      stale.freshness.current.contentHash,
      sha256(`${TS_CONTENT}// changed\n`),
    );

    const refreshed = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
      summary: "Greets a person by name. Exports hi.",
      symbols: [{ name: "hi", kind: "function", exported: true }],
      tags: [],
      expectedContentHash: stale.freshness.current.contentHash,
    })) as AnyRecord;
    assert.equal(refreshed.status, "updated");

    await Deno.remove(path.join(root, "src/hello.ts"));

    const missing = (await getFileMetadata({
      path: "src/hello.ts",
    })) as AnyRecord;
    assert.equal(missing.ok, true);
    assert.equal(missing.found, true);
    assert.equal(missing.freshness.status, "file_missing");
    assert.deepEqual(missing.freshness.current, { exists: false });

    const saveMissing = (await saveFileMetadata({
      path: "src/hello.ts",
      kind: "code",
      summary: "Greets a person by name.",
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(saveMissing.ok, false);
    assert.equal(saveMissing.error.code, "FILE_NOT_FOUND");
  });
});

Deno.test("search_file_metadata filters by text, path, tags, kind, language and symbols with pagination", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(
      root,
      "src/auth/verify-token.ts",
      "export function verifyToken(token: string) { return Boolean(token); }\nexport interface AuthPayload { sub: string }\n",
    );
    writeProjectFile(
      root,
      "src/ui/button.tsx",
      "export function Button() { return null; }\n",
    );
    writeProjectFile(
      root,
      "docs/guide.md",
      "# Guide\n\nGuía de autenticación del sistema.\n",
    );
    writeProjectFile(
      root,
      "tests/auth.test.ts",
      "export function verifyTokenTests() { return true; }\n",
    );
    writeProjectFile(root, "config/app.yaml", "port: 3000\n");

    const defined = (await defineTags({
      tags: [
        { name: "auth", description: "Auth" },
        { name: "domain:auth", description: "Auth domain" },
        { name: "security", description: "Security" },
        { name: "ui", description: "User interface" },
        { name: "docs", description: "Documentation" },
        { name: "config", description: "Configuration" },
        { name: "testing", description: "Testing" },
      ],
    })) as AnyRecord;
    assert.equal(defined.ok, true);

    const fixtures: AnyRecord[] = [
      {
        path: "src/auth/verify-token.ts",
        kind: "code",
        summary: "Verifies JWT tokens and returns the payload.",
        symbols: [
          { name: "verifyToken", kind: "function", exported: true },
          { name: "AuthPayload", kind: "interface", exported: true },
        ],
        tags: ["auth", "domain:auth", "security"],
      },
      {
        path: "src/ui/button.tsx",
        kind: "code",
        summary: "Primary button component.",
        symbols: [{ name: "Button", kind: "component", exported: true }],
        tags: ["ui"],
      },
      {
        path: "docs/guide.md",
        kind: "documentation",
        summary: "Guía de autenticación del sistema.",
        symbols: [{ name: "Guide", kind: "section", exported: false }],
        tags: ["docs"],
      },
      {
        path: "tests/auth.test.ts",
        kind: "test",
        summary: "Tests for token verification.",
        symbols: [{ name: "verifyTokenTests", kind: "function", exported: false }],
        tags: ["auth", "testing"],
      },
      {
        path: "config/app.yaml",
        kind: "config",
        summary: "Application port configuration.",
        symbols: [],
        tags: ["config"],
      },
    ];

    for (const fixture of fixtures) {
      const saved = (await saveFileMetadata(fixture)) as AnyRecord;
      assert.equal(saved.ok, true, JSON.stringify(saved));
    }

    const all = (await searchFileMetadata({})) as AnyRecord;
    assert.equal(all.ok, true);
    assert.equal(all.total, 5);
    assert.equal(all.count, 5);
    assert.equal(all.hasMore, false);
    assert.deepEqual(all.results.map((r: AnyRecord) => r.path), [
      "config/app.yaml",
      "docs/guide.md",
      "src/auth/verify-token.ts",
      "src/ui/button.tsx",
      "tests/auth.test.ts",
    ]);

    const query = (await searchFileMetadata({
      query: "verify token",
    })) as AnyRecord;
    assert.deepEqual(query.results.map((r: AnyRecord) => r.path), [
      "src/auth/verify-token.ts",
      "tests/auth.test.ts",
    ]);

    const accentQuery = (await searchFileMetadata({
      query: "autenticacion",
    })) as AnyRecord;
    assert.deepEqual(accentQuery.results.map((r: AnyRecord) => r.path), [
      "docs/guide.md",
    ]);

    const tagsAll = (await searchFileMetadata({
      tags: ["auth", "security"],
    })) as AnyRecord;
    assert.deepEqual(tagsAll.results.map((r: AnyRecord) => r.path), [
      "src/auth/verify-token.ts",
    ]);

    const tagsAny = (await searchFileMetadata({
      tags: ["ui", "config"],
      tagMatch: "any",
    })) as AnyRecord;
    assert.deepEqual(tagsAny.results.map((r: AnyRecord) => r.path), [
      "config/app.yaml",
      "src/ui/button.tsx",
    ]);

    const excluded = (await searchFileMetadata({
      tags: ["auth"],
      excludeTags: ["security"],
    })) as AnyRecord;
    assert.deepEqual(excluded.results.map((r: AnyRecord) => r.path), [
      "tests/auth.test.ts",
    ]);

    const byKind = (await searchFileMetadata({ kind: "test" })) as AnyRecord;
    assert.deepEqual(byKind.results.map((r: AnyRecord) => r.path), [
      "tests/auth.test.ts",
    ]);

    const byLanguage = (await searchFileMetadata({
      language: "TSX",
    })) as AnyRecord;
    assert.deepEqual(byLanguage.results.map((r: AnyRecord) => r.path), [
      "src/ui/button.tsx",
    ]);

    const byPrefix = (await searchFileMetadata({
      pathPrefix: "./src/auth/",
    })) as AnyRecord;
    assert.deepEqual(byPrefix.results.map((r: AnyRecord) => r.path), [
      "src/auth/verify-token.ts",
    ]);

    const bySymbolName = (await searchFileMetadata({
      symbolName: "button",
    })) as AnyRecord;
    assert.deepEqual(bySymbolName.results.map((r: AnyRecord) => r.path), [
      "src/ui/button.tsx",
    ]);

    const bySymbolFilters = (await searchFileMetadata({
      symbolKind: "function",
      symbolExported: false,
    })) as AnyRecord;
    assert.deepEqual(bySymbolFilters.results.map((r: AnyRecord) => r.path), [
      "tests/auth.test.ts",
    ]);

    const compact = all.results[2];
    assert.deepEqual(compact.symbolNames, ["AuthPayload", "verifyToken"]);
    assert.equal(compact.symbolCount, 2);
    assert.equal(compact.fileExists, true);
    assert.equal("metadata" in compact, false);

    const full = (await searchFileMetadata({
      kind: "code",
      detail: "full",
      sort: "path",
      order: "desc",
      limit: 1,
      offset: 1,
    })) as AnyRecord;
    assert.equal(full.total, 2);
    assert.equal(full.count, 1);
    assert.equal(full.hasMore, false);
    assert.equal(full.results[0].path, "src/auth/verify-token.ts");
    assert.equal(full.results[0].metadata.kind, "code");
    assert.equal(full.results[0].fileExists, true);

    await Deno.remove(path.join(root, "src/ui/button.tsx"));
    const withMissing = (await searchFileMetadata({
      pathPrefix: "src/ui",
    })) as AnyRecord;
    assert.equal(withMissing.results[0].fileExists, false);

    const invalidTag = (await searchFileMetadata({
      tags: ["Not A Tag!"],
    })) as AnyRecord;
    assert.equal(invalidTag.ok, false);
    assert.equal(invalidTag.error.code, "INVALID_INPUT");

    const badLimit = (await searchFileMetadata({ limit: 101 })) as AnyRecord;
    assert.equal(badLimit.ok, false);
    assert.equal(badLimit.error.code, "INVALID_INPUT");

    const badOffset = (await searchFileMetadata({ offset: -1 })) as AnyRecord;
    assert.equal(badOffset.ok, false);
    assert.equal(badOffset.error.code, "INVALID_INPUT");

    const undeclaredFilter = (await searchFileMetadata({
      tags: ["not-defined"],
    })) as AnyRecord;
    assert.equal(undeclaredFilter.ok, true);
    assert.equal(undeclaredFilter.total, 0);
  });
});

Deno.test("tag lifecycle: list_tags, define_tags, rename_tag and delete_tag", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "a.ts", "export const a = 1;\n");
    writeProjectFile(root, "b.ts", "export const b = 2;\n");

    const empty = (await listTags({})) as AnyRecord;
    assert.equal(empty.ok, true);
    assert.equal(empty.total, 0);

    const defined = (await defineTags({
      tags: [
        { name: "alpha", description: "Alpha tag" },
        { name: "beta", description: "Beta tag" },
        { name: "unused", description: "Unused tag" },
      ],
    })) as AnyRecord;
    assert.equal(defined.ok, true);

    const duplicateInRequest = (await defineTags({
      tags: [
        { name: "dup", description: "One" },
        { name: "Dup", description: "Two" },
      ],
    })) as AnyRecord;
    assert.equal(duplicateInRequest.ok, false);
    assert.equal(duplicateInRequest.error.code, "INVALID_INPUT");

    const invalidTag = (await defineTags({
      tags: [{ name: "-bad-", description: "Bad" }],
    })) as AnyRecord;
    assert.equal(invalidTag.ok, false);
    assert.equal(invalidTag.error.code, "INVALID_INPUT");

    const emptyDescription = (await defineTags({
      tags: [{ name: "ok", description: "   " }],
    })) as AnyRecord;
    assert.equal(emptyDescription.ok, false);
    assert.equal(emptyDescription.error.code, "INVALID_INPUT");

    for (const [file, tags] of [
      ["a.ts", ["alpha", "beta"]],
      ["b.ts", ["alpha"]],
    ] as const) {
      const saved = (await saveFileMetadata({
        path: file,
        kind: "code",
        summary: `File ${file}.`,
        symbols: [],
        tags: [...tags],
      })) as AnyRecord;
      assert.equal(saved.ok, true, JSON.stringify(saved));
    }

    const list = (await listTags({})) as AnyRecord;
    assert.equal(list.ok, true);
    assert.equal(list.total, 3);
    assert.deepEqual(list.tags, [
      { name: "alpha", description: "Alpha tag", defined: true, usageCount: 2 },
      { name: "beta", description: "Beta tag", defined: true, usageCount: 1 },
      { name: "unused", description: "Unused tag", defined: true, usageCount: 0 },
    ]);

    const renamed = (await renameTag({
      from: "alpha",
      to: "gamma",
    })) as AnyRecord;
    assert.equal(renamed.ok, true);
    assert.equal(renamed.changed, true);
    assert.equal(renamed.filesUpdated, 2);
    assert.equal(renamed.mergedDefinition, false);

    let store = readStore(root);
    assert.equal("alpha" in store.tags, false);
    assert.equal(store.tags.gamma.description, "Alpha tag");
    assert.deepEqual(store.files["a.ts"].tags, ["beta", "gamma"]);
    assert.deepEqual(store.files["b.ts"].tags, ["gamma"]);

    const merged = (await renameTag({
      from: "beta",
      to: "gamma",
    })) as AnyRecord;
    assert.equal(merged.ok, true);
    assert.equal(merged.filesUpdated, 1);
    assert.equal(merged.mergedDefinition, true);

    store = readStore(root);
    assert.equal("beta" in store.tags, false);
    assert.deepEqual(store.files["a.ts"].tags, ["gamma"]);

    const notFound = (await renameTag({
      from: "nope",
      to: "gamma",
    })) as AnyRecord;
    assert.equal(notFound.ok, false);
    assert.equal(notFound.error.code, "TAG_NOT_FOUND");

    const same = (await renameTag({
      from: "gamma",
      to: "gamma",
    })) as AnyRecord;
    assert.equal(same.ok, true);
    assert.equal(same.changed, false);

    const inUse = (await deleteTag({ tag: "gamma" })) as AnyRecord;
    assert.equal(inUse.ok, false);
    assert.equal(inUse.error.code, "TAG_IN_USE");
    assert.equal(inUse.error.details.usageCount, 2);
    assert.deepEqual(inUse.error.details.files, ["a.ts", "b.ts"]);
    assert.equal(inUse.error.details.truncated, false);

    const unusedDeleted = (await deleteTag({ tag: "unused" })) as AnyRecord;
    assert.equal(unusedDeleted.ok, true);
    assert.equal(unusedDeleted.deleted, true);
    assert.equal(unusedDeleted.filesUpdated, 0);

    const forced = (await deleteTag({
      tag: "gamma",
      removeFromFiles: true,
    })) as AnyRecord;
    assert.equal(forced.ok, true);
    assert.equal(forced.deleted, true);
    assert.equal(forced.filesUpdated, 2);

    store = readStore(root);
    assert.deepEqual(store.files["a.ts"].tags, []);
    assert.deepEqual(store.files["b.ts"].tags, []);

    const absent = (await deleteTag({ tag: "gamma" })) as AnyRecord;
    assert.equal(absent.ok, true);
    assert.equal(absent.deleted, false);
    assert.equal(absent.filesUpdated, 0);
  });
});

Deno.test("delete_file_metadata and prune_file_metadata maintain the store", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "a.ts", "export const a = 1;\n");
    writeProjectFile(root, "b.ts", "export const b = 2;\n");

    for (const file of ["a.ts", "b.ts"]) {
      const saved = (await saveFileMetadata({
        path: file,
        kind: "code",
        summary: `File ${file}.`,
        symbols: [],
        tags: [],
      })) as AnyRecord;
      assert.equal(saved.ok, true);
    }

    const storeBefore = readStoreText(root);
    const dryRun = (await pruneFileMetadata({ dryRun: true })) as AnyRecord;
    assert.equal(dryRun.ok, true);
    assert.deepEqual(dryRun.removed, []);
    assert.equal(dryRun.count, 0);
    assert.equal(readStoreText(root), storeBefore);

    const noop = (await pruneFileMetadata({})) as AnyRecord;
    assert.equal(noop.ok, true);
    assert.deepEqual(noop.removed, []);
    assert.equal(readStoreText(root), storeBefore);

    await Deno.remove(path.join(root, "b.ts"));

    const preview = (await pruneFileMetadata({ dryRun: true })) as AnyRecord;
    assert.deepEqual(preview.removed, ["b.ts"]);
    assert.equal(preview.count, 1);
    assert.equal(readStoreText(root), storeBefore);

    const pruned = (await pruneFileMetadata({})) as AnyRecord;
    assert.equal(pruned.ok, true);
    assert.deepEqual(pruned.removed, ["b.ts"]);
    assert.equal(pruned.count, 1);
    assert.deepEqual(Object.keys(readStore(root).files), ["a.ts"]);

    const deleted = (await deleteFileMetadata({ path: "a.ts" })) as AnyRecord;
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.fileStillExists, true);
    assert.ok(typeof deleted.hint === "string");
    assert.deepEqual(Object.keys(readStore(root).files), []);

    const deletedAgain = (await deleteFileMetadata({
      path: "a.ts",
    })) as AnyRecord;
    assert.equal(deletedAgain.ok, true);
    assert.equal(deletedAgain.deleted, false);

    const badDryRun = (await pruneFileMetadata({
      dryRun: "yes",
    })) as AnyRecord;
    assert.equal(badDryRun.ok, false);
    assert.equal(badDryRun.error.code, "INVALID_INPUT");
  });
});

Deno.test("files matched by .gitignore are ignored by metadata tools", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "src/app.ts", "export const app = 1;\n");
    writeProjectFile(root, "generated/out.ts", "export const out = 1;\n");
    writeProjectFile(root, "temp.secret", "secret\n");
    writeProjectFile(root, "keep.secret", "keep\n");
    writeProjectFile(root, "pkg/ignored.ts", "export const ignored = 1;\n");
    writeProjectFile(root, "pkg/ok.ts", "export const ok = 1;\n");
    writeProjectFile(root, "pkg/cache.tmp", "tmp\n");

    const defined = (await defineTags({
      tags: [
        { name: "shared", description: "Shared tag" },
        { name: "hidden", description: "Hidden-only tag" },
      ],
    })) as AnyRecord;
    assert.equal(defined.ok, true);

    const tracked: Array<{ path: string; tags: string[] }> = [
      { path: "src/app.ts", tags: ["shared"] },
      { path: "generated/out.ts", tags: ["shared", "hidden"] },
      { path: "temp.secret", tags: ["shared"] },
      { path: "keep.secret", tags: ["shared"] },
      { path: "pkg/ignored.ts", tags: ["shared"] },
      { path: "pkg/ok.ts", tags: ["shared"] },
      { path: "pkg/cache.tmp", tags: ["shared"] },
    ];

    for (const fixture of tracked) {
      const saved = (await saveFileMetadata({
        path: fixture.path,
        kind: "code",
        summary: `File ${fixture.path}.`,
        symbols: [],
        tags: fixture.tags,
      })) as AnyRecord;
      assert.equal(saved.ok, true, JSON.stringify(saved));
    }

    writeProjectFile(root, "pkg/.gitignore", "*.tmp\n");
    writeProjectFile(
      root,
      ".gitignore",
      "generated/\n*.secret\n!keep.secret\npkg/ignored.ts\n",
    );

    const ignoredGet = (await getFileMetadata({
      path: "generated/out.ts",
    })) as AnyRecord;
    assert.equal(ignoredGet.ok, false);
    assert.equal(ignoredGet.error.code, "GITIGNORED_PATH");

    const ignoredSave = (await saveFileMetadata({
      path: "temp.secret",
      kind: "data",
      summary: "Should not be tracked.",
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(ignoredSave.ok, false);
    assert.equal(ignoredSave.error.code, "GITIGNORED_PATH");

    const allowedGet = (await getFileMetadata({
      path: "keep.secret",
    })) as AnyRecord;
    assert.equal(allowedGet.ok, true);
    assert.equal(allowedGet.found, true);

    const search = (await searchFileMetadata({})) as AnyRecord;
    assert.equal(search.ok, true);
    assert.equal(search.total, 3);
    assert.deepEqual(search.results.map((result: AnyRecord) => result.path), [
      "keep.secret",
      "pkg/ok.ts",
      "src/app.ts",
    ]);

    const tags = (await listTags({})) as AnyRecord;
    assert.equal(tags.ok, true);
    const shared = tags.tags.find((tag: AnyRecord) => tag.name === "shared");
    const hidden = tags.tags.find((tag: AnyRecord) => tag.name === "hidden");
    assert.equal(shared.usageCount, 3);
    assert.equal(hidden.usageCount, 0);

    const removedTag = (await deleteTag({ tag: "hidden" })) as AnyRecord;
    assert.equal(removedTag.ok, true);
    assert.equal(removedTag.deleted, true);
    assert.equal(removedTag.filesUpdated, 0);

    const storeBeforePrune = readStoreText(root);
    const preview = (await pruneFileMetadata({ dryRun: true })) as AnyRecord;
    assert.equal(preview.ok, true);
    assert.deepEqual(preview.removed, [
      "generated/out.ts",
      "pkg/cache.tmp",
      "pkg/ignored.ts",
      "temp.secret",
    ]);
    assert.equal(preview.count, 4);
    assert.equal(readStoreText(root), storeBeforePrune);

    const pruned = (await pruneFileMetadata({})) as AnyRecord;
    assert.equal(pruned.ok, true);
    assert.deepEqual(pruned.removed, preview.removed);
    assert.equal(pruned.count, 4);
    assert.deepEqual(Object.keys(readStore(root).files), [
      "keep.secret",
      "pkg/ok.ts",
      "src/app.ts",
    ]);
  });
});

Deno.test("store integrity errors never overwrite a corrupt or unsupported store", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "a.ts", "export const a = 1;\n");

    const corruptText = "{ not valid json";
    Deno.writeTextFileSync(path.join(root, STORE_FILENAME), corruptText);

    const corruptGet = (await getFileMetadata({ path: "a.ts" })) as AnyRecord;
    assert.equal(corruptGet.ok, false);
    assert.equal(corruptGet.error.code, "STORE_CORRUPT");

    const corruptSave = (await saveFileMetadata({
      path: "a.ts",
      kind: "code",
      summary: "x",
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(corruptSave.ok, false);
    assert.equal(corruptSave.error.code, "STORE_CORRUPT");
    assert.equal(readStoreText(root), corruptText);

    Deno.writeTextFileSync(
      path.join(root, STORE_FILENAME),
      JSON.stringify({ schemaVersion: 2, updatedAt: "", tags: {}, files: {} }),
    );

    const unsupported = (await listTags({})) as AnyRecord;
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.error.code, "STORE_VERSION_UNSUPPORTED");

    const invalidShape = JSON.stringify({
      schemaVersion: 1,
      updatedAt: "x",
      tags: {},
      files: { "a.ts": { kind: "code" } },
    });
    Deno.writeTextFileSync(path.join(root, STORE_FILENAME), invalidShape);

    const invalidStore = (await searchFileMetadata({})) as AnyRecord;
    assert.equal(invalidStore.ok, false);
    assert.equal(invalidStore.error.code, "STORE_CORRUPT");

    const stillInvalid = readStoreText(root);
    assert.equal(stillInvalid, invalidShape);
  });
});

Deno.test("metadata validation rejects bad symbols, limits and formats", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "a.ts", "export const a = 1;\n");

    const longSummary = "x".repeat(1001);
    const tooLong = (await saveFileMetadata({
      path: "a.ts",
      kind: "code",
      summary: longSummary,
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.error.code, "INVALID_METADATA");
    assert.equal(tooLong.error.details.issues[0].field, "summary");

    const collapsed = (await saveFileMetadata({
      path: "a.ts",
      kind: "code",
      summary: `${"x".repeat(500)}\n\n     ${"y".repeat(499)}`,
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(collapsed.ok, true);
    assert.equal(collapsed.metadata.summary.length, 1000);

    const badSymbols = (await saveFileMetadata({
      path: "a.ts",
      kind: "code",
      summary: "ok",
      symbols: [
        { name: "has space", kind: "function", exported: true },
        { name: "dup", kind: "function", exported: true },
        { name: "dup", kind: "function", exported: false },
      ],
      tags: [],
    })) as AnyRecord;
    assert.equal(badSymbols.ok, false);
    assert.equal(badSymbols.error.code, "INVALID_METADATA");
    assert.ok(badSymbols.error.details.issues.length >= 2);

    const badSymbolKind = (await saveFileMetadata({
      path: "a.ts",
      kind: "code",
      summary: "ok",
      symbols: [{ name: "validName", kind: "not-a-kind", exported: true }],
      tags: [],
    })) as AnyRecord;
    assert.equal(badSymbolKind.ok, false);
    assert.equal(badSymbolKind.error.code, "INVALID_METADATA");

    const tooManySymbols = Array.from({ length: 201 }, (_, index) => ({
      name: `symbol${index}`,
      kind: "function",
      exported: true,
    }));
    const symbolsLimit = (await saveFileMetadata({
      path: "a.ts",
      kind: "code",
      summary: "ok",
      symbols: tooManySymbols,
      tags: [],
    })) as AnyRecord;
    assert.equal(symbolsLimit.ok, false);
    assert.equal(symbolsLimit.error.code, "INVALID_METADATA");

    const badKind = (await saveFileMetadata({
      path: "a.ts",
      kind: "nonsense",
      summary: "ok",
      symbols: [],
      tags: [],
    })) as AnyRecord;
    assert.equal(badKind.ok, false);

    const tooManyTags = (await defineTags({
      tags: Array.from({ length: 21 }, (_, index) => ({
        name: `tag-${index}`,
        description: `Tag ${index}`,
      })),
    })) as AnyRecord;
    assert.equal(tooManyTags.ok, true);

    const tagLimit = (await saveFileMetadata({
      path: "a.ts",
      kind: "code",
      summary: "ok",
      symbols: [],
      tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`),
    })) as AnyRecord;
    assert.equal(tagLimit.ok, false);
    assert.equal(tagLimit.error.code, "INVALID_METADATA");
    assert.ok(
      tagLimit.error.details.issues.some((issue: AnyRecord) =>
        issue.field === "tags"
      ),
    );
  });
});

Deno.test("concurrent mutations are serialized by the lock and stale locks are broken", async () => {
  await withTempProject(async (root) => {
    writeProjectFile(root, "a.ts", "export const a = 1;\n");
    writeProjectFile(root, "b.ts", "export const b = 2;\n");
    writeProjectFile(root, "c.ts", "export const c = 3;\n");

    const defined = (await defineTags({
      tags: [{ name: "shared", description: "Shared tag" }],
    })) as AnyRecord;
    assert.equal(defined.ok, true);

    const results = await Promise.all([
      saveFileMetadata({
        path: "a.ts",
        kind: "code",
        summary: "File a.",
        symbols: [],
        tags: ["shared"],
      }),
      saveFileMetadata({
        path: "b.ts",
        kind: "code",
        summary: "File b.",
        symbols: [],
        tags: ["shared"],
      }),
      saveFileMetadata({
        path: "c.ts",
        kind: "code",
        summary: "File c.",
        symbols: [],
        tags: ["shared"],
      }),
    ]) as AnyRecord[];

    for (const result of results) {
      assert.equal(result.ok, true, JSON.stringify(result));
    }

    const store = readStore(root);
    assert.deepEqual(Object.keys(store.files), ["a.ts", "b.ts", "c.ts"]);

    // Simulate a stale lock left by a crashed process.
    const lockDir = path.join(root, ".file-metadata.lock");
    Deno.mkdirSync(lockDir);
    const oldSeconds = (Date.now() - 60_000) / 1000;
    Deno.utimeSync(lockDir, oldSeconds, oldSeconds);

    const recovered = (await saveFileMetadata({
      path: "a.ts",
      kind: "code",
      summary: "File a updated.",
      symbols: [],
      tags: ["shared"],
    })) as AnyRecord;
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    assert.equal(recovered.status, "updated");

    // The lock directory must be released after the call.
    assert.equal(
      await Deno.stat(lockDir).then(() => true, () => false),
      false,
    );
  });
});

Deno.test("toolMeta schemas are valid JSON schemas and accept sample arguments", () => {
  const metas = [
    getFileMetadataMeta,
    searchFileMetadataMeta,
    saveFileMetadataMeta,
    deleteFileMetadataMeta,
    pruneFileMetadataMeta,
    listTagsMeta,
    defineTagsMeta,
    renameTagMeta,
    deleteTagMeta,
  ];

  const samples: Record<string, AnyRecord> = {
    get_file_metadata: { path: "src/hello.ts" },
    search_file_metadata: { tags: ["auth"] },
    save_file_metadata: {
      path: "src/hello.ts",
      kind: "code",
      summary: "Hello helpers.",
      symbols: [{ name: "hi", kind: "function", exported: true }],
      tags: ["auth"],
    },
    delete_file_metadata: { path: "src/hello.ts" },
    prune_file_metadata: { dryRun: true },
    list_tags: {},
    define_tags: {
      tags: [{ name: "auth", description: "Auth logic" }],
    },
    rename_tag: { from: "auth", to: "authentication" },
    delete_tag: { tag: "auth", removeFromFiles: true },
  };

  for (const metaFn of metas) {
    const meta = metaFn();
    assert.equal(typeof meta.name, "string");
    assert.equal(typeof meta.description, "string");
    assert.ok(meta.name.length > 0);
    assert.ok(meta.description.length > 20);
    assert.ok(meta.inputSchema && typeof meta.inputSchema === "object");

    const jsonSchema = meta.inputSchema as Record<string, unknown>;
    const validator = z.fromJSONSchema(jsonSchema);
    const sample = samples[meta.name];
    assert.ok(sample, `missing sample for ${meta.name}`);

    // The host parses arguments with z.fromJSONSchema(inputSchema) before calling the handler.
    assert.doesNotThrow(() => validator.parse(sample));

    if (meta.name === "save_file_metadata") {
      // Loose objects: computed/unknown fields are accepted and ignored.
      const withExtras = {
        ...sample,
        language: "typescript",
        contentHash: "a".repeat(64),
        symbols: [{ ...sample.symbols[0], description: "ignored" }],
      };
      assert.doesNotThrow(() => validator.parse(withExtras));
    }
  }
});
