import * as path from "node:path";
import {
  type IEdit,
  type TOutputSegment,
  writeSegmentsAtomically,
} from "./files.ts";
import {
  addAtPath,
  cloneValue,
  getAtPath,
  removeAtPath,
  replaceAtPath,
} from "./tree.ts";
import { type JValue, valuesEqual } from "./model.ts";
import {
  applyEditsToFile,
  captureValue,
  collectStructure,
  planAddRaw,
  planAddValue,
  planRemovePaths,
  planReplaceStrict,
} from "./mutate.ts";
import {
  formatPointer,
  isPathPrefix,
  parsePath,
  pathsEqual,
  type TPath,
} from "./path.ts";
import { ToolError } from "./result.ts";
import { readValueArgument } from "./source.ts";
import { hasOwn } from "./tooling.ts";

export type TPatchOpName = "add" | "remove" | "replace" | "move" | "copy" | "test";
const OP_NAMES: TPatchOpName[] = ["add", "remove", "replace", "move", "copy", "test"];

export interface IPatchOperation {
  op: TPatchOpName;
  path: TPath;
  from?: TPath;
  value?: JValue;
}

/** Validates and normalizes RFC 6902 style operations (with valueJson support). */
export function parsePatchOperations(input: unknown): IPatchOperation[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new ToolError("INVALID_INPUT", "operations must be a non-empty array of patch operations.");
  }
  const allowedKeys = new Set(["op", "path", "from", "value", "valueJson"]);
  return input.map((raw, index) => {
    const label = `operations[${index}]`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new ToolError("INVALID_INPUT", `${label} must be an object.`);
    }
    const object = raw as Record<string, unknown>;
    for (const key of Object.keys(object)) {
      if (!allowedKeys.has(key)) {
        throw new ToolError(
          "INVALID_INPUT",
          `${label} has unknown field "${key}". Allowed fields: op, path, from, value, valueJson.`,
        );
      }
    }
    if (typeof object.op !== "string" || !OP_NAMES.includes(object.op as TPatchOpName)) {
      throw new ToolError(
        "INVALID_INPUT",
        `${label}.op must be one of: ${OP_NAMES.join(", ")}.`,
      );
    }
    const op = object.op as TPatchOpName;

    if (!hasOwn(object, "path") || object.path === undefined) {
      throw new ToolError(
        "INVALID_INPUT",
        `${label}.path is required. Use "" or [] for the document root.`,
      );
    }
    const targetPath = parsePath(object.path, `${label}.path`);

    if (op === "move" || op === "copy") {
      if (!hasOwn(object, "from") || object.from === undefined) {
        throw new ToolError("INVALID_INPUT", `${label}.from is required for ${op}.`);
      }
      if (hasOwn(object, "value") || hasOwn(object, "valueJson")) {
        throw new ToolError("INVALID_INPUT", `${label} (${op}) must not include value/valueJson.`);
      }
      return {
        op,
        path: targetPath,
        from: parsePath(object.from, `${label}.from`),
      };
    }

    if (hasOwn(object, "from")) {
      throw new ToolError("INVALID_INPUT", `${label}.from is only valid for move and copy.`);
    }

    if (op === "add" || op === "replace" || op === "test") {
      const value = readValueArgument(object, "value", true)!;
      return { op, path: targetPath, value };
    }

    if (hasOwn(object, "value") || hasOwn(object, "valueJson")) {
      throw new ToolError("INVALID_INPUT", `${label} (${op}) must not include value/valueJson.`);
    }
    return { op, path: targetPath };
  });
}

export function wrapOperationError(index: number, operation: IPatchOperation, error: unknown): never {
  if (error instanceof ToolError) {
    throw new ToolError(
      error.code,
      `Operation ${index + 1} (${operation.op} ${formatPointer(operation.path) || "/"}) failed: ${error.message}`,
      {
        details: {
          operation: index + 1,
          op: operation.op,
          path: formatPointer(operation.path),
          ...(error.details !== undefined ? { cause: error.details } : {}),
        },
        hint: error.hint,
      },
    );
  }
  throw error;
}

/** Applies operations sequentially to an in-memory tree. */
export function applyPatchToTree(
  initialRoot: JValue,
  operations: readonly IPatchOperation[],
): { root: JValue; changed: boolean } {
  let root = initialRoot;
  let changed = false;

  operations.forEach((operation, index) => {
    try {
      switch (operation.op) {
        case "test": {
          const target = getAtPath(root, operation.path);
          if (!target.found) {
            throw new ToolError(
              "PATH_NOT_FOUND",
              `No value exists at path "${formatPointer(operation.path) || "/"}" to test.`,
              { details: { path: formatPointer(operation.path) } },
            );
          }
          if (!valuesEqual(target.value!, operation.value!)) {
            throw new ToolError(
              "TEST_FAILED",
              `Test failed at "${formatPointer(operation.path) || "/"}": the current value is not equal to the expected value.`,
              { details: { path: formatPointer(operation.path) } },
            );
          }
          return;
        }
        case "add": {
          root = addAtPath(root, operation.path, operation.value!);
          changed = true;
          return;
        }
        case "replace": {
          root = replaceAtPath(root, operation.path, operation.value!);
          changed = true;
          return;
        }
        case "remove": {
          root = removeAtPath(root, operation.path);
          changed = true;
          return;
        }
        case "copy": {
          const source = getAtPath(root, operation.from!);
          if (!source.found) {
            throw new ToolError(
              "PATH_NOT_FOUND",
              `No value exists at from path "${formatPointer(operation.from!)}" to copy.`,
              { details: { from: formatPointer(operation.from!) } },
            );
          }
          root = addAtPath(root, operation.path, cloneValue(source.value!));
          changed = true;
          return;
        }
        case "move": {
          const from = operation.from!;
          if (pathsEqual(from, operation.path)) {
            if (!getAtPath(root, from).found) {
              throw new ToolError(
                "PATH_NOT_FOUND",
                `No value exists at from path "${formatPointer(from)}" to move.`,
                { details: { from: formatPointer(from) } },
              );
            }
            return;
          }
          if (isPathPrefix(from, operation.path)) {
            throw new ToolError(
              "PATCH_CONFLICT",
              `Cannot move "${formatPointer(from)}" into one of its own descendants ("${formatPointer(operation.path)}").`,
              { details: { from: formatPointer(from), path: formatPointer(operation.path) } },
            );
          }
          const source = getAtPath(root, from);
          if (!source.found) {
            throw new ToolError(
              "PATH_NOT_FOUND",
              `No value exists at from path "${formatPointer(from)}" to move.`,
              { details: { from: formatPointer(from) } },
            );
          }
          root = removeAtPath(root, from);
          root = addAtPath(root, operation.path, source.value!);
          changed = true;
          return;
        }
      }
    } catch (error) {
      wrapOperationError(index, operation, error);
    }
  });

  return { root, changed };
}

function locateForManipulation(filePath: string, target: TPath) {
  const pointer = formatPointer(target);
  const scan = collectStructure(filePath, new Set([pointer]), new Set());
  return scan.nodes.get(pointer);
}

function writeEdits(sourcePath: string, edits: readonly IEdit[], targetPath: string): void {
  applyEditsToFile(sourcePath, edits, targetPath);
}

/**
 * Applies operations sequentially to a JSON file using temp files inside
 * workDir. The original file is never touched. Each operation streams a
 * complete validated intermediate document. Returns the final temp file when
 * at least one operation changed the document.
 */
export function executeFilePatch(
  sourcePath: string,
  operations: readonly IPatchOperation[],
  workDir: string,
): { changed: boolean; finalPath: string | null } {
  let current = sourcePath;
  let step = 0;
  let changed = false;

  const nextPath = (): string => path.join(workDir, `step-${++step}.json`);

  operations.forEach((operation, index) => {
    try {
      switch (operation.op) {
        case "test": {
          const target = captureValue(current, operation.path);
          if (!target.found) {
            throw new ToolError(
              "PATH_NOT_FOUND",
              `No value exists at path "${formatPointer(operation.path) || "/"}" to test.`,
              { details: { path: formatPointer(operation.path) } },
            );
          }
          if (!valuesEqual(target.value!, operation.value!)) {
            throw new ToolError(
              "TEST_FAILED",
              `Test failed at "${formatPointer(operation.path) || "/"}": the current value is not equal to the expected value.`,
              { details: { path: formatPointer(operation.path) } },
            );
          }
          return;
        }
        case "add": {
          const output = nextPath();
          writeEdits(current, planAddValue(current, operation.path, operation.value!), output);
          current = output;
          changed = true;
          return;
        }
        case "replace": {
          const output = nextPath();
          writeEdits(current, planReplaceStrict(current, operation.path, operation.value!), output);
          current = output;
          changed = true;
          return;
        }
        case "remove": {
          if (operation.path.length === 0) {
            throw new ToolError(
              "CANNOT_REMOVE_ROOT",
              "The root document cannot be removed. Use add or replace at the root path to set a new document.",
            );
          }
          const plan = planRemovePaths(current, [operation.path], false);
          if (plan.missing.length > 0) {
            throw new ToolError(
              "PATH_NOT_FOUND",
              `No value exists at path "${formatPointer(operation.path)}" to remove.`,
              { details: { path: formatPointer(operation.path) } },
            );
          }
          const output = nextPath();
          writeEdits(current, plan.edits, output);
          current = output;
          changed = true;
          return;
        }
        case "copy": {
          const sourceNode = locateForManipulation(current, operation.from!);
          if (!sourceNode) {
            throw new ToolError(
              "PATH_NOT_FOUND",
              `No value exists at from path "${formatPointer(operation.from!)}" to copy.`,
              { details: { from: formatPointer(operation.from!) } },
            );
          }
          const rawParts: TOutputSegment[] = [{
            kind: "source",
            start: sourceNode.valueStart,
            end: sourceNode.end,
          }];
          const output = nextPath();
          writeEdits(current, planAddRaw(current, operation.path, rawParts).edits, output);
          current = output;
          changed = true;
          return;
        }
        case "move": {
          const from = operation.from!;
          const fromPointer = formatPointer(from);
          if (pathsEqual(from, operation.path)) {
            if (!locateForManipulation(current, from)) {
              throw new ToolError(
                "PATH_NOT_FOUND",
                `No value exists at from path "${fromPointer}" to move.`,
                { details: { from: fromPointer } },
              );
            }
            return;
          }
          if (isPathPrefix(from, operation.path)) {
            throw new ToolError(
              "PATCH_CONFLICT",
              `Cannot move "${fromPointer}" into one of its own descendants ("${formatPointer(operation.path)}").`,
              { details: { from: fromPointer, path: formatPointer(operation.path) } },
            );
          }
          const sourceNode = locateForManipulation(current, from);
          if (!sourceNode) {
            throw new ToolError(
              "PATH_NOT_FOUND",
              `No value exists at from path "${fromPointer}" to move.`,
              { details: { from: fromPointer } },
            );
          }
          const sourceFile = current;
          const rawParts: TOutputSegment[] = [{
            kind: "source",
            start: sourceNode.valueStart,
            end: sourceNode.end,
            sourcePath: sourceFile,
          }];

          const removePlan = planRemovePaths(current, [from], false);
          if (removePlan.missing.length > 0) {
            throw new ToolError(
              "PATH_NOT_FOUND",
              `No value exists at from path "${fromPointer}" to move.`,
              { details: { from: fromPointer } },
            );
          }
          const removedPath = nextPath();
          writeEdits(current, removePlan.edits, removedPath);
          current = removedPath;

          const addPlan = planAddRaw(current, operation.path, rawParts);
          const addedPath = nextPath();
          writeEdits(current, addPlan.edits, addedPath);
          current = addedPath;
          changed = true;
          return;
        }
      }
    } catch (error) {
      wrapOperationError(index, operation, error);
    }
  });

  return { changed, finalPath: changed ? current : null };
}

/** Streams the completed working file into the final target atomically. */
export function commitWorkingFile(
  workingPath: string,
  targetAbs: string,
  options: { mode?: number } = {},
) {
  const size = Deno.statSync(workingPath).size;
  return writeSegmentsAtomically(
    workingPath,
    [{ kind: "source", start: 0, end: size }],
    targetAbs,
    options,
  );
}
