import * as path from "node:path";
import { z } from "zod";
import { createGitIgnore } from "../shared/gitignore.ts";
import { parseJsonc } from "../shared/jsonc.ts";
import { toFailure } from "../shared/result.ts";
import { compareStrings } from "../shared/text.ts";
import { errorMessage, parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  includeDependencies: z.boolean().optional().describe(
    "Include declared direct dependencies from package.json and import specifiers from deno.json. Default true.",
  ),
  maxDependencies: z.number().int().min(1).max(500).optional().describe(
    "Maximum total dependency entries returned across all groups. Default 100.",
  ),
});

const MANIFEST_FILES = [
  "package.json",
  "deno.json",
  "deno.jsonc",
  "pyproject.toml",
  "requirements.txt",
  "Cargo.toml",
  "go.mod",
  "composer.json",
  "Gemfile",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
];

const CONFIG_FILES = [
  "tsconfig.json",
  "jsconfig.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Makefile",
  "justfile",
  "Dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  ".env.example",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".npmrc",
  ".nvmrc",
  ".node-version",
  ".python-version",
];

const DOC_FILES = [
  "README.md",
  "README",
  "CONTRIBUTING.md",
  "AGENTS.md",
  "CHANGELOG.md",
  "docs",
];

const ENTRY_POINT_CANDIDATES = [
  "src/index.ts",
  "src/main.ts",
  "src/app.ts",
  "index.ts",
  "main.ts",
  "mod.ts",
  "src/index.js",
  "index.js",
  "server.ts",
  "src/server.ts",
  "main.py",
  "app.py",
  "src/main.rs",
];

const MAX_SCRIPTS = 100;
const MAX_TOP_LEVEL_PER_KIND = 200;

interface IScriptEntry {
  runner: string;
  source: string;
  name: string;
  command: string;
  invoke: string;
}

function existsRel(rootAbs: string, relPath: string): boolean {
  try {
    Deno.statSync(path.join(rootAbs, ...relPath.split("/")));
    return true;
  } catch {
    return false;
  }
}

function readTextIfExists(rootAbs: string, relPath: string): string | null {
  const abs = path.join(rootAbs, ...relPath.split("/"));
  try {
    if (!Deno.statSync(abs).isFile) return null;
    return Deno.readTextFileSync(abs);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(value)) return out;
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === "string") out[key] = raw;
    else if (isRecord(raw)) out[key] = JSON.stringify(raw);
  }
  return out;
}

export function toolMeta() {
  return {
    name: "project_overview",
    title: "Project Overview",
    description:
      "Return a compact deterministic overview of the project without reading every config file: detected stack and package managers, top-level files/directories, existing manifest/config/doc/entry-point/CI files, declared scripts with ready-to-use invoke commands, and direct dependencies from package.json and deno.json(c). " +
      "Files and directories matched by .gitignore are ignored. " +
      "Call this first to orient yourself before listing or searching files.",
    tags: ["overview"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const includeDependencies = parsed.includeDependencies ?? true;
    const maxDependencies = parsed.maxDependencies ?? 100;

    const rootAbs = Deno.cwd();
    const warnings: string[] = [];
    const gitignore = createGitIgnore(rootAbs);
    const fileExists = (relPath: string): boolean =>
      !gitignore.isIgnored(relPath, false) && existsRel(rootAbs, relPath);
    const dirExists = (relPath: string): boolean =>
      !gitignore.isIgnored(relPath, true) && existsRel(rootAbs, relPath);

    // Top-level entries.
    const dirs: string[] = [];
    const files: string[] = [];
    try {
      const entries = Array.from(Deno.readDirSync(rootAbs));
      entries.sort((a, b) => compareStrings(a.name, b.name));
      for (const entry of entries) {
        if (gitignore.isIgnored(entry.name, entry.isDirectory)) continue;
        if (entry.isDirectory) dirs.push(entry.name);
        else files.push(entry.name);
      }
    } catch (error) {
      warnings.push(`Could not list project root: ${errorMessage(error)}`);
    }

    // package.json
    let packageJson: Record<string, unknown> | null = null;
    const pkgText = fileExists("package.json")
      ? readTextIfExists(rootAbs, "package.json")
      : null;
    if (pkgText !== null) {
      try {
        const parsedPkg = JSON.parse(pkgText.replace(/^\uFEFF/, ""));
        if (isRecord(parsedPkg)) packageJson = parsedPkg;
        else warnings.push("package.json is not a JSON object.");
      } catch (error) {
        warnings.push(`Could not parse package.json: ${errorMessage(error)}`);
      }
    }

    // deno.json / deno.jsonc
    let denoConfig: Record<string, unknown> | null = null;
    let denoConfigFile: string | null = null;
    for (const candidate of ["deno.json", "deno.jsonc"]) {
      if (!fileExists(candidate)) continue;
      const text = readTextIfExists(rootAbs, candidate);
      if (text === null) continue;
      denoConfigFile = candidate;
      try {
        const parsedDeno = parseJsonc(text);
        if (isRecord(parsedDeno)) denoConfig = parsedDeno;
        else warnings.push(`${candidate} is not a JSON object.`);
      } catch (error) {
        warnings.push(`Could not parse ${candidate}: ${errorMessage(error)}`);
      }
      break;
    }

    const packageManagers: string[] = [];
    const addPackageManager = (value: string): void => {
      if (!packageManagers.includes(value)) packageManagers.push(value);
    };
    if (packageJson) {
      const declared = packageJson.packageManager;
      if (typeof declared === "string" && declared.trim().length > 0) {
        addPackageManager(declared.trim().split("@")[0]!);
      }
    }
    const lockfileManagers: Array<[string, string]> = [
      ["package-lock.json", "npm"],
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["bun.lock", "bun"],
      ["bun.lockb", "bun"],
      ["deno.lock", "deno"],
      ["poetry.lock", "poetry"],
      ["uv.lock", "uv"],
      ["Pipfile.lock", "pipenv"],
      ["requirements.txt", "pip"],
      ["Cargo.lock", "cargo"],
      ["go.sum", "go"],
    ];
    for (const [lockfile, manager] of lockfileManagers) {
      if (fileExists(lockfile)) addPackageManager(manager);
    }

    const nodeManager = ["pnpm", "yarn", "bun", "npm"].find((pm) => packageManagers.includes(pm)) ??
      "npm";

    // Stack heuristics.
    const stack: string[] = [];
    const addStack = (value: string): void => {
      if (!stack.includes(value)) stack.push(value);
    };
    if (packageJson) addStack("node");
    if (denoConfig || denoConfigFile || fileExists("deno.lock")) addStack("deno");
    let hasTypeScriptDep = false;
    if (packageJson) {
      for (const group of ["dependencies", "devDependencies", "peerDependencies"]) {
        const deps = packageJson[group];
        if (isRecord(deps) && Object.prototype.hasOwnProperty.call(deps, "typescript")) {
          hasTypeScriptDep = true;
        }
      }
    }
    if (
      fileExists("tsconfig.json") || hasTypeScriptDep ||
      (denoConfig !== null && denoConfigFile !== null) ||
      ENTRY_POINT_CANDIDATES.some((p) => p.endsWith(".ts") && fileExists(p))
    ) {
      addStack("typescript");
    }
    if (
      fileExists("pyproject.toml") || fileExists("requirements.txt") ||
      fileExists("setup.py")
    ) addStack("python");
    if (fileExists("Cargo.toml")) addStack("rust");
    if (fileExists("go.mod")) addStack("go");
    if (fileExists("composer.json")) addStack("php");
    if (fileExists("Gemfile")) addStack("ruby");
    if (fileExists("pom.xml") || fileExists("build.gradle") || fileExists("build.gradle.kts")) {
      addStack("java");
    }
    if (fileExists("Dockerfile") || fileExists("compose.yml") || fileExists("docker-compose.yml")) {
      addStack("docker");
    }
    if (dirExists(".github/workflows")) addStack("github-actions");
    if (dirExists(".git")) addStack("git");

    // Existing notable files.
    const existingManifests = MANIFEST_FILES.filter((p) => fileExists(p));
    const existingConfigs = CONFIG_FILES.filter((p) => fileExists(p));
    const existingDocs = DOC_FILES.filter((p) => fileExists(p));
    const entryPoints = ENTRY_POINT_CANDIDATES.filter((p) => fileExists(p));
    const ci: string[] = [];
    try {
      const workflowDir = path.join(rootAbs, ".github", "workflows");
      for (const entry of Array.from(Deno.readDirSync(workflowDir))) {
        if (!entry.isFile || !/\.ya?ml$/i.test(entry.name)) continue;
        const workflowRel = `.github/workflows/${entry.name}`;
        if (gitignore.isIgnored(workflowRel, false)) continue;
        ci.push(workflowRel);
      }
      ci.sort(compareStrings);
    } catch {
      // No workflows directory.
    }

    // Scripts.
    const scripts: IScriptEntry[] = [];
    if (packageJson && isRecord(packageJson.scripts)) {
      for (const [name, command] of Object.entries(stringMap(packageJson.scripts)).sort((a, b) => compareStrings(a[0], b[0]))) {
        if (scripts.length >= MAX_SCRIPTS) break;
        scripts.push({
          runner: nodeManager,
          source: "package.json",
          name,
          command,
          invoke: `${nodeManager} run ${name}`,
        });
      }
    }
    if (denoConfig && isRecord(denoConfig.tasks)) {
      for (const [name, command] of Object.entries(stringMap(denoConfig.tasks)).sort((a, b) => compareStrings(a[0], b[0]))) {
        if (scripts.length >= MAX_SCRIPTS) break;
        scripts.push({
          runner: "deno",
          source: denoConfigFile ?? "deno.json",
          name,
          command,
          invoke: `deno task ${name}`,
        });
      }
    }

    // Dependencies (bounded).
    let dependencies: Record<string, unknown> | undefined;
    let dependenciesTruncated = false;
    if (includeDependencies) {
      const result: Record<string, unknown> = {};
      let budget = maxDependencies;

      if (packageJson) {
        const pkgDeps: Record<string, string[]> = {};
        for (const group of ["dependencies", "devDependencies", "peerDependencies"]) {
          const raw = packageJson[group];
          if (!isRecord(raw)) continue;
          const entries: string[] = [];
          for (const [name, version] of Object.entries(raw).sort((a, b) => compareStrings(a[0], b[0]))) {
            if (budget <= 0) {
              dependenciesTruncated = true;
              break;
            }
            entries.push(`${name}@${typeof version === "string" ? version : JSON.stringify(version)}`);
            budget--;
          }
          if (entries.length > 0) pkgDeps[group] = entries;
        }
        if (Object.keys(pkgDeps).length > 0) result.packageJson = pkgDeps;
      }

      if (denoConfig && isRecord(denoConfig.imports)) {
        const imports: string[] = [];
        for (const key of Object.keys(denoConfig.imports).sort(compareStrings)) {
          if (budget <= 0) {
            dependenciesTruncated = true;
            break;
          }
          imports.push(key);
          budget--;
        }
        if (imports.length > 0) result.deno = { imports };
      }

      if (Object.keys(result).length > 0 || dependenciesTruncated) {
        dependencies = result;
      }
    }

    const name = typeof packageJson?.name === "string"
      ? packageJson.name
      : denoConfig && typeof denoConfig.name === "string"
      ? denoConfig.name
      : path.basename(rootAbs);

    const response: Record<string, unknown> = {
      ok: true,
      name,
      stack,
      packageManagers,
      topLevel: {
        dirs: dirs.slice(0, MAX_TOP_LEVEL_PER_KIND),
        files: files.slice(0, MAX_TOP_LEVEL_PER_KIND),
        ...(dirs.length > MAX_TOP_LEVEL_PER_KIND || files.length > MAX_TOP_LEVEL_PER_KIND
          ? { truncated: true }
          : {}),
      },
      files: {
        manifests: existingManifests,
        configs: existingConfigs,
        docs: existingDocs,
        entryPoints,
        ci,
      },
      scripts,
    };
    if (dependencies !== undefined) {
      response.dependencies = dependencies;
      if (dependenciesTruncated) response.dependenciesTruncated = true;
    }
    if (warnings.length > 0) response.warnings = warnings;
    return response;
  } catch (error) {
    return toFailure(error);
  }
}
