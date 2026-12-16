import { z } from "zod";
import { createGitIgnore } from "../shared/gitignore.ts";
import { compileGlobList } from "../shared/glob.ts";
import { resolveExistingPath } from "../shared/paths.ts";
import { ToolError, toFailure } from "../shared/result.ts";
import { collectProjectFiles } from "../shared/text.ts";
import { parseArgs } from "../shared/tooling.ts";

const inputSchema = z.object({
  path: z.string().optional().describe(
    'Project-relative directory scope to list. Defaults to the project root ".".',
  ),
  include: z.array(z.string()).optional().describe(
    'Glob patterns selecting files, e.g. ["src/**/*.ts"]. Patterns without "/" match the file basename anywhere.',
  ),
  exclude: z.array(z.string()).optional().describe(
    'Additional glob patterns to skip files, e.g. ["*.test.ts"]. Files matched by the project .gitignore are always skipped.',
  ),
  useDefaultExcludes: z.boolean().optional().describe(
    "Skip default ignored directories (.git, node_modules, context_modules, dist, build, coverage, vendor, etc.). Default true. Files matched by the project .gitignore are always skipped regardless of this option.",
  ),
  offset: z.number().int().min(0).optional().describe(
    "Number of matching files to skip for pagination. Default 0.",
  ),
  limit: z.number().int().min(1).max(5000).optional().describe(
    "Maximum number of file paths returned. Default 200.",
  ),
});

export function toolMeta() {
  return {
    name: "list_files",
    title: "List Project Files",
    description:
      "List project files under a directory scope as sorted project-relative POSIX paths, with optional include/exclude globs and offset/limit pagination. " +
      "Use it to discover the repository layout cheaply before searching or reading files; files matched by .gitignore and common generated and vendored directories are skipped by default. " +
      "Returns total, count, offset, limit, hasMore and files.",
    tags: ["files"],
    inputSchema: inputSchema.toJSONSchema(),
  };
}

export function toolHandler(args: Record<string, unknown>) {
  try {
    const parsed = parseArgs(inputSchema, args);
    const include = compileGlobList(parsed.include, "include");
    const exclude = compileGlobList(parsed.exclude, "exclude");
    const useDefaultExcludes = parsed.useDefaultExcludes ?? true;
    const offset = parsed.offset ?? 0;
    const limit = parsed.limit ?? 200;

    const scope = resolveExistingPath(parsed.path ?? ".", {
      allowRoot: true,
      expected: "directory",
    });

    if (
      scope.relativePath !== "" &&
      createGitIgnore().isIgnored(scope.relativePath, true)
    ) {
      throw new ToolError(
        "GITIGNORED_PATH",
        `"${scope.relativePath}" is ignored by .gitignore.`,
        {
          hint: "Files and directories matched by .gitignore are not listed. Edit .gitignore or list a different scope.",
        },
      );
    }

    const files = collectProjectFiles(scope.absolutePath, scope.relativePath, {
      include,
      exclude,
      useDefaultExcludes,
    });
    const total = files.length;
    const page = files.slice(offset, offset + limit);

    return {
      ok: true,
      path: scope.relativePath === "" ? "." : scope.relativePath,
      total,
      count: page.length,
      offset,
      limit,
      hasMore: offset + page.length < total,
      files: page,
    };
  } catch (error) {
    return toFailure(error);
  }
}
