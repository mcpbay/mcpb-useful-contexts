import assert from "node:assert/strict";
import * as path from "node:path";
import { toolHandler as fileSlice, toolMeta as fileSliceMeta } from "../tools/file-slice.ts";
import { toolHandler as listFiles, toolMeta as listFilesMeta } from "../tools/list-files.ts";
import { toolHandler as overview, toolMeta as overviewMeta } from "../tools/project-overview.ts";
import { toolHandler as searchText, toolMeta as searchTextMeta } from "../tools/search-text.ts";

// deno-lint-ignore no-explicit-any
type AnyRecord = Record<string, any>;

async function withTempProject(
  fn: (root: string) => Promise<void> | void,
): Promise<void> {
  const originalCwd = Deno.cwd();
  const root = await Deno.makeTempDir({ prefix: "mcpb-code-search-test-" });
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

function writeProjectFile(root: string, relativePath: string, content: string | Uint8Array): void {
  const absolute = path.join(root, ...relativePath.split("/"));
  Deno.mkdirSync(path.dirname(absolute), { recursive: true });
  Deno.writeFileSync(absolute, typeof content === "string" ? new TextEncoder().encode(content) : content);
}

Deno.test("tool metadata exposes expected names and tags", () => {
  assert.equal(overviewMeta().name, "project_overview");
  assert.deepEqual(overviewMeta().tags, ["overview"]);
  assert.equal(listFilesMeta().name, "list_files");
  assert.deepEqual(listFilesMeta().tags, ["files"]);
  assert.equal(searchTextMeta().name, "search_text");
  assert.deepEqual(searchTextMeta().tags, ["search"]);
  assert.equal(fileSliceMeta().name, "file_slice");
  assert.deepEqual(fileSliceMeta().tags, ["files", "read"]);
});

Deno.test("project_overview summarizes manifests, scripts, stack and dependencies", async () => {
  await withTempProject((root) => {
    writeProjectFile(
      root,
      "package.json",
      JSON.stringify({
        name: "demo-app",
        version: "1.0.0",
        packageManager: "pnpm@9.1.0",
        scripts: { test: "vitest run", build: "tsc -b" },
        dependencies: { zod: "^4.3.6", picocolors: "^1.1.0" },
        devDependencies: { typescript: "^5.6.0" },
      }),
    );
    writeProjectFile(
      root,
      "deno.jsonc",
      `{
        // Deno config with comments
        "tasks": {
          "check": "deno check src/",
        },
        "imports": {
          "zod": "npm:zod@^4.3.6",
          "std/": "jsr:@std/",
        },
      }`,
    );
    writeProjectFile(root, "tsconfig.json", "{}");
    writeProjectFile(root, "package-lock.json", "{}");
    writeProjectFile(root, "README.md", "# Demo\n");
    writeProjectFile(root, "Dockerfile", "FROM scratch\n");
    writeProjectFile(root, ".github/workflows/ci.yml", "name: ci\n");
    writeProjectFile(root, "src/index.ts", "export const x = 1;\n");
    writeProjectFile(root, "notes.txt", "notes\n");

    const result = overview({}) as AnyRecord;
    assert.equal(result.ok, true);
    assert.equal(result.name, "demo-app");
    assert.ok(result.stack.includes("node"));
    assert.ok(result.stack.includes("deno"));
    assert.ok(result.stack.includes("typescript"));
    assert.ok(result.stack.includes("docker"));
    assert.ok(result.stack.includes("github-actions"));
    assert.ok(result.packageManagers.includes("pnpm"));
    assert.ok(result.packageManagers.includes("npm"));
    assert.deepEqual(result.topLevel.dirs, [".github", "src"]);
    assert.ok(result.topLevel.files.includes("package.json"));
    assert.deepEqual(result.files.manifests, ["package.json", "deno.jsonc"]);
    assert.ok(result.files.configs.includes("tsconfig.json"));
    assert.ok(result.files.configs.includes("package-lock.json"));
    assert.ok(result.files.docs.includes("README.md"));
    assert.deepEqual(result.files.entryPoints, ["src/index.ts"]);
    assert.deepEqual(result.files.ci, [".github/workflows/ci.yml"]);
    assert.deepEqual(
      result.scripts.map((s: AnyRecord) => [s.runner, s.name, s.invoke]),
      [
        ["pnpm", "build", "pnpm run build"],
        ["pnpm", "test", "pnpm run test"],
        ["deno", "check", "deno task check"],
      ],
    );
    assert.deepEqual(result.dependencies.packageJson.dependencies, [
      "picocolors@^1.1.0",
      "zod@^4.3.6",
    ]);
    assert.deepEqual(result.dependencies.packageJson.devDependencies, ["typescript@^5.6.0"]);
    assert.deepEqual(result.dependencies.deno.imports, ["std/", "zod"]);

    const capped = overview({ maxDependencies: 2 }) as AnyRecord;
    assert.equal(capped.ok, true);
    assert.equal(capped.dependenciesTruncated, true);
    const totalDeps = Object.values(capped.dependencies.packageJson)
      .reduce((sum: number, list: unknown) => sum + (list as string[]).length, 0);
    assert.equal(totalDeps, 2);

    const withoutDeps = overview({ includeDependencies: false }) as AnyRecord;
    assert.equal(withoutDeps.ok, true);
    assert.equal("dependencies" in withoutDeps, false);
    assert.equal("dependenciesTruncated" in withoutDeps, false);
  });
});

Deno.test("gitignore rules hide matched files across all tools", async () => {
  await withTempProject((root) => {
    writeProjectFile(
      root,
      ".gitignore",
      [
        "# comments are ignored",
        "*.env",
        "dist/",
        "*.log",
        "!important.log",
        "docs/*.md",
        "!docs/readme.md",
        "generated/",
        "!generated/keep.ts",
        "pkg/secret.txt",
        "AGENTS.md",
      ].join("\n") + "\n",
    );
    writeProjectFile(root, "src/a.ts", "const MAGIC = 1;\n");
    writeProjectFile(root, "README.md", "# Docs\n");
    writeProjectFile(root, "AGENTS.md", "MAGIC\n");
    writeProjectFile(root, "app.env", "MAGIC=1\n");
    writeProjectFile(root, "app.log", "MAGIC\n");
    writeProjectFile(root, "important.log", "MAGIC\n");
    writeProjectFile(root, "dist/out.js", "MAGIC\n");
    writeProjectFile(root, "sub/dist/out.js", "MAGIC\n");
    writeProjectFile(root, "docs/a.md", "MAGIC\n");
    writeProjectFile(root, "docs/readme.md", "MAGIC\n");
    writeProjectFile(root, "generated/keep.ts", "MAGIC\n");
    writeProjectFile(root, "pkg/secret.txt", "MAGIC\n");
    writeProjectFile(root, "pkg/other.txt", "MAGIC\n");
    writeProjectFile(root, "pkg/.gitignore", "*.tmp\n");
    writeProjectFile(root, "pkg/cache.tmp", "MAGIC\n");

    const listed = listFiles({}) as AnyRecord;
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.files, [
      ".gitignore",
      "README.md",
      "docs/readme.md",
      "important.log",
      "pkg/.gitignore",
      "pkg/other.txt",
      "src/a.ts",
    ]);

    const noDefaults = listFiles({ useDefaultExcludes: false }) as AnyRecord;
    assert.equal(noDefaults.ok, true);
    assert.ok(noDefaults.files.includes(".gitignore"));
    assert.ok(!noDefaults.files.includes("dist/out.js"));
    assert.ok(!noDefaults.files.includes("sub/dist/out.js"));
    assert.ok(!noDefaults.files.includes("app.log"));
    assert.ok(!noDefaults.files.includes("pkg/cache.tmp"));
    assert.ok(!noDefaults.files.includes("app.env"));

    const ignoredDir = listFiles({ path: "dist" }) as AnyRecord;
    assert.equal(ignoredDir.ok, false);
    assert.equal(ignoredDir.error.code, "GITIGNORED_PATH");

    const search = searchText({
      pattern: "MAGIC",
      literal: true,
      maxMatches: 50,
    }) as AnyRecord;
    assert.equal(search.ok, true);
    assert.deepEqual(
      search.matches.map((group: AnyRecord) => group.path),
      ["docs/readme.md", "important.log", "pkg/other.txt", "src/a.ts"],
    );

    const ignoredSearchFile = searchText({
      pattern: "MAGIC",
      literal: true,
      path: "app.env",
    }) as AnyRecord;
    assert.equal(ignoredSearchFile.ok, false);
    assert.equal(ignoredSearchFile.error.code, "GITIGNORED_PATH");

    const ignoredSearchDir = searchText({
      pattern: "MAGIC",
      literal: true,
      path: "generated",
    }) as AnyRecord;
    assert.equal(ignoredSearchDir.ok, false);
    assert.equal(ignoredSearchDir.error.code, "GITIGNORED_PATH");

    const ignoredSlice = fileSlice({ path: "app.env" }) as AnyRecord;
    assert.equal(ignoredSlice.ok, false);
    assert.equal(ignoredSlice.error.code, "GITIGNORED_PATH");

    const allowedSlice = fileSlice({ path: "important.log" }) as AnyRecord;
    assert.equal(allowedSlice.ok, true);
    assert.equal(allowedSlice.lines[0].text, "MAGIC");

    const summary = overview({}) as AnyRecord;
    assert.equal(summary.ok, true);
    assert.ok(!summary.topLevel.dirs.includes("dist"));
    assert.ok(!summary.topLevel.dirs.includes("generated"));
    assert.ok(!summary.topLevel.files.includes("AGENTS.md"));
    assert.ok(!summary.files.docs.includes("AGENTS.md"));
    assert.ok(summary.topLevel.files.includes(".gitignore"));
  });
});

Deno.test("project_overview reports warnings for broken manifest instead of failing", async () => {
  await withTempProject((root) => {
    writeProjectFile(root, "package.json", "{ not json");
    const result = overview({}) as AnyRecord;
    assert.equal(result.ok, true);
    assert.ok(Array.isArray(result.warnings) && result.warnings.length > 0);
  });
});

Deno.test("list_files filters, paginates and honours default excludes", async () => {
  await withTempProject((root) => {
    writeProjectFile(root, "src/a.ts", "a\n");
    writeProjectFile(root, "src/b.test.ts", "b\n");
    writeProjectFile(root, "docs/readme.md", "doc\n");
    writeProjectFile(root, "root.txt", "root\n");
    writeProjectFile(root, "node_modules/dep/index.ts", "dep\n");
    writeProjectFile(root, "vendor/lib.ts", "vendor\n");
    writeProjectFile(root, "dist/out.js", "dist\n");
    writeProjectFile(root, ".git/config", "[core]\n");

    const all = listFiles({}) as AnyRecord;
    assert.equal(all.ok, true);
    assert.deepEqual(all.files, ["docs/readme.md", "root.txt", "src/a.ts", "src/b.test.ts"]);
    assert.equal(all.total, 4);
    assert.equal(all.hasMore, false);

    const tsOnly = listFiles({ include: ["*.ts"] }) as AnyRecord;
    assert.deepEqual(tsOnly.files, ["src/a.ts", "src/b.test.ts"]);

    const noTests = listFiles({ include: ["*.ts"], exclude: ["*.test.ts"] }) as AnyRecord;
    assert.deepEqual(noTests.files, ["src/a.ts"]);

    const scoped = listFiles({ path: "src", include: ["src/*.ts"] }) as AnyRecord;
    assert.equal(scoped.path, "src");
    assert.deepEqual(scoped.files, ["src/a.ts", "src/b.test.ts"]);

    const paged = listFiles({ offset: 1, limit: 2 }) as AnyRecord;
    assert.deepEqual(paged.files, ["root.txt", "src/a.ts"]);
    assert.equal(paged.count, 2);
    assert.equal(paged.hasMore, true);
    assert.equal(paged.total, 4);

    const withDefaults = listFiles({ useDefaultExcludes: false }) as AnyRecord;
    assert.equal(withDefaults.ok, true);
    assert.ok(withDefaults.files.includes("node_modules/dep/index.ts"));
    assert.ok(withDefaults.files.includes("vendor/lib.ts"));
    assert.ok(withDefaults.files.includes("dist/out.js"));
    assert.ok(withDefaults.files.includes(".git/config"));

    const fileScope = listFiles({ path: "root.txt" }) as AnyRecord;
    assert.equal(fileScope.ok, false);
    assert.equal(fileScope.error.code, "NOT_A_DIRECTORY");

    const outside = listFiles({ path: "../" }) as AnyRecord;
    assert.equal(outside.ok, false);
    assert.equal(outside.error.code, "PATH_OUTSIDE_PROJECT");
  });
});

const A_TS = [
  "const alpha = 1;",
  "function hello(name: string) {",
  "  return `Hello ${name}`; // TODO greet",
  "}",
].join("\n") + "\n";

const B_TS = [
  "const beta = 2;",
  "const ALPHA = alpha + 1;",
].join("\n") + "\n";

Deno.test("search_text finds literal and regex matches with line and column", async () => {
  await withTempProject((root) => {
    writeProjectFile(root, "src/a.ts", A_TS);
    writeProjectFile(root, "src/b.ts", B_TS);
    writeProjectFile(root, "docs/note.md", "Alpha document\nsecond line\nthird TODO\n");
    writeProjectFile(root, "node_modules/dep/index.ts", "const alpha = 99;\n");
    writeProjectFile(
      root,
      "assets/data.bin",
      new Uint8Array([0x61, 0x6c, 0x70, 0x68, 0x61, 0x00, 0x62]),
    );

    const literal = searchText({ pattern: "alpha", literal: true }) as AnyRecord;
    assert.equal(literal.ok, true);
    assert.equal(literal.matchCount, 2);
    assert.deepEqual(literal.matches.map((g: AnyRecord) => g.path), ["src/a.ts", "src/b.ts"]);
    assert.deepEqual(literal.matches[0].matches[0], {
      line: 1,
      column: 7,
      text: "const alpha = 1;",
    });
    assert.equal(literal.matches[1].matches[0].line, 2);
    assert.equal(literal.skipped.binary, 1);

    const insensitive = searchText({ pattern: "alpha", literal: true, caseSensitive: false }) as AnyRecord;
    assert.ok(insensitive.matches.some((g: AnyRecord) => g.path === "docs/note.md"));
    assert.equal(insensitive.matchCount, 4);

    const regex = searchText({ pattern: "const\\s+(alpha|beta)", include: ["**/*.ts"] }) as AnyRecord;
    assert.equal(regex.ok, true);
    assert.deepEqual(regex.matches.map((g: AnyRecord) => g.path), ["src/a.ts", "src/b.ts"]);

    const scoped = searchText({ pattern: "TODO", path: "docs" }) as AnyRecord;
    assert.equal(scoped.matchCount, 1);
    assert.equal(scoped.matches[0].matches[0].line, 3);

    const context = searchText({ pattern: "TODO", include: ["**/*.ts"], contextLines: 1 }) as AnyRecord;
    const hit = context.matches[0].matches[0];
    assert.equal(hit.line, 3);
    assert.deepEqual(hit.before, ["function hello(name: string) {"]);
    assert.deepEqual(hit.after, ["}"]);

    const excluded = searchText({ pattern: "const", exclude: ["src/a.ts"] }) as AnyRecord;
    assert.deepEqual(excluded.matches.map((g: AnyRecord) => g.path), ["src/b.ts"]);
  });
});

Deno.test("search_text paginates with cursor and reports truncation", async () => {
  await withTempProject((root) => {
    const lines = Array.from({ length: 5 }, (_, i) => `const value${i} = ${i};`).join("\n") + "\n";
    writeProjectFile(root, "src/many.ts", lines);
    writeProjectFile(root, "src/other.ts", "const value99 = 99;\n");

    const page1 = searchText({
      pattern: "value",
      include: ["**/*.ts"],
      maxMatchesPerFile: 2,
      maxMatches: 2,
    }) as AnyRecord;
    assert.equal(page1.ok, true);
    assert.equal(page1.matchCount, 2);
    assert.equal(page1.truncated, true);
    assert.ok(typeof page1.nextCursor === "string");
    assert.equal(page1.matches[0].path, "src/many.ts");
    assert.deepEqual(page1.matches[0].matches.map((m: AnyRecord) => m.line), [1, 2]);

    const seen: string[] = page1.matches[0].matches.map((m: AnyRecord) => `many:${m.line}`);
    let cursor: string | undefined = page1.nextCursor;
    let pages = 1;
    while (cursor) {
      const next = searchText({
        pattern: "value",
        include: ["**/*.ts"],
        maxMatchesPerFile: 2,
        maxMatches: 2,
        cursor,
      }) as AnyRecord;
      pages++;
      assert.equal(next.ok, true);
      for (const group of next.matches as AnyRecord[]) {
        for (const match of group.matches as AnyRecord[]) {
          seen.push(`${group.path === "src/many.ts" ? "many" : "other"}:${match.line}`);
        }
      }
      cursor = next.truncated ? next.nextCursor : undefined;
      assert.ok(pages < 10, "pagination should terminate");
    }
    assert.deepEqual(seen, [
      "many:1",
      "many:2",
      "many:3",
      "many:4",
      "many:5",
      "other:1",
    ]);

    const allInOne = searchText({ pattern: "value", include: ["**/*.ts"], maxMatches: 50 }) as AnyRecord;
    assert.equal(allInOne.truncated, false);
    assert.equal(allInOne.matchCount, 6);
    assert.equal("nextCursor" in allInOne, false);

    const invalidCursor = searchText({ pattern: "value", cursor: "not-a-cursor" }) as AnyRecord;
    assert.equal(invalidCursor.ok, false);
    assert.equal(invalidCursor.error.code, "INVALID_CURSOR");
  });
});

Deno.test("search_text clips long lines around the match and enforces byte budget", async () => {
  await withTempProject((root) => {
    const longLine = `${"x".repeat(300)}NEEDLE${"y".repeat(300)}`;
    writeProjectFile(root, "src/long.ts", longLine + "\n");
    const one = searchText({
      pattern: "NEEDLE",
      literal: true,
      include: ["*.ts"],
      maxLineLength: 40,
    }) as AnyRecord;
    assert.equal(one.ok, true);
    const match = one.matches[0].matches[0];
    assert.equal(match.column, 301);
    assert.ok(match.text.includes("NEEDLE"));
    assert.ok(match.text.startsWith("..."));
    assert.ok(match.text.endsWith("..."));

    const manyLines = Array.from({ length: 40 }, (_, i) => `needle line ${i} ${"z".repeat(80)}`).join("\n");
    writeProjectFile(root, "src/many.ts", manyLines + "\n");
    const budgeted = searchText({
      pattern: "needle",
      literal: true,
      include: ["src/many.ts"],
      maxMatches: 50,
      maxBytes: 1024,
    }) as AnyRecord;
    assert.equal(budgeted.ok, true);
    assert.ok(budgeted.matchCount >= 1);
    assert.ok(budgeted.matchCount < 40);
    assert.equal(budgeted.truncated, true);
    assert.ok(typeof budgeted.nextCursor === "string");
  });
});

Deno.test("search_text validates pattern, scope and zero-length matches", async () => {
  await withTempProject((root) => {
    writeProjectFile(root, "a.txt", "aa\n\nbb\n");
    writeProjectFile(root, "b.txt", "abab\n");

    const invalid = searchText({ pattern: "(" }) as AnyRecord;
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error.code, "INVALID_PATTERN");

    const missing = searchText({ pattern: "a", path: "nope" }) as AnyRecord;
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "PATH_NOT_FOUND");

    const outside = searchText({ pattern: "a", path: "../outside" }) as AnyRecord;
    assert.equal(outside.ok, false);
    assert.equal(outside.error.code, "PATH_OUTSIDE_PROJECT");

    const zero = searchText({ pattern: "a*", include: ["a.txt"], maxMatches: 50 }) as AnyRecord;
    assert.equal(zero.ok, true);
    assert.ok(zero.matchCount > 0);

    const fileScope = searchText({ pattern: "bb", path: "a.txt" }) as AnyRecord;
    assert.equal(fileScope.ok, true);
    assert.equal(fileScope.matchCount, 1);
    assert.deepEqual(fileScope.matches[0].matches[0], { line: 3, column: 1, text: "bb" });
  });
});

Deno.test("file_slice reads ranges, pages and clips lines", async () => {
  await withTempProject((root) => {
    const content = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
    writeProjectFile(root, "src/a.ts", content);
    writeProjectFile(root, "src/long.txt", "abcdefghijklmnop\n");
    writeProjectFile(root, "empty.txt", "");

    const full = fileSlice({ path: "src/a.ts" }) as AnyRecord;
    assert.equal(full.ok, true);
    assert.equal(full.totalLines, 10);
    assert.equal(full.startLine, 1);
    assert.equal(full.endLine, 10);
    assert.equal(full.hasMore, false);
    assert.equal(full.lines.length, 10);
    assert.deepEqual(full.lines[0], { line: 1, text: "line 1" });

    const page = fileSlice({ path: "src/a.ts", startLine: 3, maxLines: 2 }) as AnyRecord;
    assert.deepEqual(page.lines, [
      { line: 3, text: "line 3" },
      { line: 4, text: "line 4" },
    ]);
    assert.equal(page.hasMore, true);
    assert.equal(page.nextStartLine, 5);

    const range = fileSlice({ path: "src/a.ts", startLine: 8, endLine: 9 }) as AnyRecord;
    assert.equal(range.endLine, 9);
    assert.equal(range.hasMore, true);

    const beyond = fileSlice({ path: "src/a.ts", startLine: 100 }) as AnyRecord;
    assert.equal(beyond.ok, true);
    assert.deepEqual(beyond.lines, []);
    assert.equal(beyond.endLine, 99);
    assert.equal(beyond.hasMore, false);

    const badRange = fileSlice({ path: "src/a.ts", startLine: 5, endLine: 2 }) as AnyRecord;
    assert.equal(badRange.ok, false);
    assert.equal(badRange.error.code, "INVALID_INPUT");

    const clipped = fileSlice({ path: "src/long.txt", maxLineLength: 5 }) as AnyRecord;
    assert.deepEqual(clipped.lines[0], { line: 1, text: "abcde..." });

    const empty = fileSlice({ path: "empty.txt" }) as AnyRecord;
    assert.equal(empty.ok, true);
    assert.equal(empty.totalLines, 0);
    assert.deepEqual(empty.lines, []);

    const directory = fileSlice({ path: "src" }) as AnyRecord;
    assert.equal(directory.ok, false);
    assert.equal(directory.error.code, "NOT_A_FILE");

    const missing = fileSlice({ path: "nope.txt" }) as AnyRecord;
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "PATH_NOT_FOUND");
  });
});
