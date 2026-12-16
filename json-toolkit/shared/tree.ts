import { type JValue, type JObject } from "./model.ts";
import { formatPointer, type TPath } from "./path.ts";
import { ToolError } from "./result.ts";

export function cloneValue(value: JValue): JValue {
  if (value instanceof Map) {
    const clone: JObject = new Map();
    for (const [key, item] of value) clone.set(key, cloneValue(item));
    return clone;
  }
  if (Array.isArray(value)) return value.map(cloneValue);
  return value; // null, boolean, string, JNumber (immutable)
}

function describeValue(value: JValue): string {
  if (value instanceof Map) return "object";
  if (Array.isArray(value)) return "array";
  return "scalar";
}

function arrayIndex(
  segment: string,
  pointer: string,
  allowAppend: boolean,
  length: number,
): number {
  if (segment === "-" && allowAppend) return length;
  if (!/^(0|[1-9][0-9]*)$/.test(segment)) {
    throw new ToolError(
      "INVALID_INDEX",
      `"${segment}" is not a valid array index at ${pointer || "/"}. Use a non-negative integer without leading zeros.`,
    );
  }
  const index = Number(segment);
  if (!Number.isSafeInteger(index)) {
    throw new ToolError(
      "INVALID_INDEX",
      `Array index "${segment}" at ${pointer || "/"} is too large.`,
    );
  }
  return index;
}

/** Returns the parent container of a non-root path. */
function resolveParent(root: JValue, path: TPath): JObject | JValue[] {
  let current: JValue = root;
  for (let i = 0; i < path.length - 1; i++) {
    const segment = path[i]!;
    const here = formatPointer(path.slice(0, i + 1));
    if (current instanceof Map) {
      if (!current.has(segment)) {
        throw new ToolError(
          "PATH_NOT_FOUND",
          `No value exists at parent path "${here}".`,
          {
            details: { path: here },
            hint: "Create missing object parents with createParents=true, or check the path.",
          },
        );
      }
      current = current.get(segment)!;
    } else if (Array.isArray(current)) {
      const index = arrayIndex(segment, here, false, current.length);
      if (index >= current.length) {
        throw new ToolError(
          "INDEX_OUT_OF_RANGE",
          `Array index ${index} at "${formatPointer(path.slice(0, i)) || "/"}" is out of range (length ${current.length}).`,
          { details: { path: here, index, length: current.length } },
        );
      }
      current = current[index]!;
    } else {
      const parentPointer = formatPointer(path.slice(0, i));
      throw new ToolError(
        "TYPE_MISMATCH",
        `Cannot descend through a scalar at "${parentPointer || "/"}" while resolving "${formatPointer(path)}".`,
        { details: { path: parentPointer, actualType: describeValue(current) } },
      );
    }
  }

  if (!(current instanceof Map) && !Array.isArray(current)) {
    const parentPointer = formatPointer(path.slice(0, -1));
    throw new ToolError(
      "TYPE_MISMATCH",
      `Parent of "${formatPointer(path)}" is a scalar, not an object or array.`,
      { details: { path: parentPointer, actualType: describeValue(current) } },
    );
  }
  return current;
}

export function getAtPath(
  root: JValue,
  path: TPath,
): { found: boolean; value?: JValue } {
  let current: JValue = root;
  for (let i = 0; i < path.length; i++) {
    const segment = path[i]!;
    if (current instanceof Map) {
      if (!current.has(segment)) return { found: false };
      current = current.get(segment)!;
    } else if (Array.isArray(current)) {
      if (!/^(0|[1-9][0-9]*)$/.test(segment)) return { found: false };
      const index = Number(segment);
      if (index >= current.length) return { found: false };
      current = current[index]!;
    } else {
      return { found: false };
    }
  }
  return { found: true, value: current };
}

/**
 * Ergonomic set: replaces an existing value, appends to an array when the
 * index equals its length, and can create missing object parents.
 */
export function setAtPath(
  root: JValue,
  path: TPath,
  value: JValue,
  createParents: boolean,
): JValue {
  if (path.length === 0) return value;

  let current: JValue = root;
  for (let i = 0; i < path.length - 1; i++) {
    const segment = path[i]!;
    const nextPointer = formatPointer(path.slice(0, i + 1));

    if (current instanceof Map) {
      if (!current.has(segment)) {
        if (!createParents) {
          throw new ToolError(
            "PATH_NOT_FOUND",
            `No value exists at parent path "${nextPointer}".`,
            {
              details: { path: nextPointer },
              hint: "Pass createParents=true to create missing object containers.",
            },
          );
        }
        const created: JObject = new Map();
        current.set(segment, created);
        current = created;
        continue;
      }
      const next = current.get(segment)!;
      if (!(next instanceof Map) && !Array.isArray(next)) {
        throw new ToolError(
          "TYPE_MISMATCH",
          `Cannot create a child under the scalar value at "${nextPointer}".`,
          { details: { path: nextPointer, actualType: describeValue(next) } },
        );
      }
      current = next;
      continue;
    }

    if (Array.isArray(current)) {
      const pointerHere = formatPointer(path.slice(0, i));
      const index = arrayIndex(segment, nextPointer, false, current.length);
      if (index >= current.length) {
        throw new ToolError(
          "INDEX_OUT_OF_RANGE",
          `Array index ${index} at "${pointerHere || "/"}" is out of range (length ${current.length}). Intermediate array elements are never created automatically.`,
          { details: { path: nextPointer, index, length: current.length } },
        );
      }
      current = current[index]!;
      continue;
    }

    const pointerHere = formatPointer(path.slice(0, i));
    throw new ToolError(
      "TYPE_MISMATCH",
      `Cannot descend through a scalar at "${pointerHere || "/"}" while resolving "${formatPointer(path)}".`,
      { details: { path: pointerHere, actualType: describeValue(current) } },
    );
  }

  const last = path[path.length - 1]!;
  if (current instanceof Map) {
    current.set(last, value);
    return root;
  }
  if (Array.isArray(current)) {
    const pointerHere = formatPointer(path.slice(0, -1));
    const index = arrayIndex(last, formatPointer(path), false, current.length);
    if (index > current.length) {
      throw new ToolError(
        "INDEX_OUT_OF_RANGE",
        `Array index ${index} at "${pointerHere || "/"}" is out of range (length ${current.length}). Use index ${current.length} to append.`,
        { details: { path: formatPointer(path), index, length: current.length } },
      );
    }
    if (index === current.length) current.push(value);
    else current[index] = value;
    return root;
  }

  const parentPointer = formatPointer(path.slice(0, -1));
  throw new ToolError(
    "TYPE_MISMATCH",
    `Parent of "${formatPointer(path)}" is a scalar, not an object or array.`,
    { details: { path: parentPointer, actualType: describeValue(current) } },
  );
}

/** RFC 6902 add semantics: array indices insert instead of replacing. */
export function addAtPath(root: JValue, path: TPath, value: JValue): JValue {
  if (path.length === 0) return value;
  const parent = resolveParent(root, path);
  const last = path[path.length - 1]!;
  if (parent instanceof Map) {
    parent.set(last, value);
    return root;
  }
  const index = arrayIndex(last, formatPointer(path), true, parent.length);
  if (index > parent.length) {
    throw new ToolError(
      "INDEX_OUT_OF_RANGE",
      `Array index ${index} at "${formatPointer(path.slice(0, -1)) || "/"}" is out of range for add (length ${parent.length}).`,
      { details: { path: formatPointer(path), index, length: parent.length } },
    );
  }
  parent.splice(index, 0, value);
  return root;
}

export function replaceAtPath(root: JValue, path: TPath, value: JValue): JValue {
  if (path.length === 0) return value;
  const parent = resolveParent(root, path);
  const last = path[path.length - 1]!;
  if (parent instanceof Map) {
    if (!parent.has(last)) {
      throw new ToolError(
        "PATH_NOT_FOUND",
        `No value exists at path "${formatPointer(path)}" to replace.`,
        { details: { path: formatPointer(path) } },
      );
    }
    parent.set(last, value);
    return root;
  }
  const index = arrayIndex(last, formatPointer(path), false, parent.length);
  if (index >= parent.length) {
    throw new ToolError(
      "INDEX_OUT_OF_RANGE",
      `Array index ${index} at "${formatPointer(path.slice(0, -1)) || "/"}" is out of range for replace (length ${parent.length}).`,
      { details: { path: formatPointer(path), index, length: parent.length } },
    );
  }
  parent[index] = value;
  return root;
}

export function removeAtPath(root: JValue, path: TPath): JValue {
  if (path.length === 0) {
    throw new ToolError(
      "CANNOT_REMOVE_ROOT",
      "The root document cannot be removed. Use json_patch with replace to set a new root value.",
    );
  }
  const parent = resolveParent(root, path);
  const last = path[path.length - 1]!;
  if (parent instanceof Map) {
    if (!parent.has(last)) {
      throw new ToolError(
        "PATH_NOT_FOUND",
        `No value exists at path "${formatPointer(path)}" to remove.`,
        { details: { path: formatPointer(path) } },
      );
    }
    parent.delete(last);
    return root;
  }
  const index = arrayIndex(last, formatPointer(path), false, parent.length);
  if (index >= parent.length) {
    throw new ToolError(
      "INDEX_OUT_OF_RANGE",
      `Array index ${index} at "${formatPointer(path.slice(0, -1)) || "/"}" is out of range for remove (length ${parent.length}).`,
      { details: { path: formatPointer(path), index, length: parent.length } },
    );
  }
  parent.splice(index, 1);
  return root;
}

/**
 * Batch removal relative to the original document: all paths are resolved
 * first, then array indices of the same parent are removed from highest to
 * lowest so they refer to the original array, matching file behavior.
 */
export function removePathsFromTree(
  root: JValue,
  paths: readonly TPath[],
  ignoreMissing: boolean,
): { root: JValue; removed: string[]; missing: string[] } {
  let current = root;
  const removed: string[] = [];
  const missing: string[] = [];
  const toRemove: TPath[] = [];

  for (const path of paths) {
    const pointer = formatPointer(path);
    if (!getAtPath(root, path).found) {
      if (!ignoreMissing) {
        throw new ToolError(
          "PATH_NOT_FOUND",
          `No value exists at path "${pointer}" to remove.`,
          { details: { path: pointer } },
        );
      }
      missing.push(pointer);
      continue;
    }
    toRemove.push(path);
    removed.push(pointer);
  }

  const sorted = [...toRemove].sort((a, b) => {
    const parentA = formatPointer(a.slice(0, -1));
    const parentB = formatPointer(b.slice(0, -1));
    if (parentA === parentB) {
      const lastA = a[a.length - 1] ?? "";
      const lastB = b[b.length - 1] ?? "";
      if (/^(0|[1-9][0-9]*)$/.test(lastA) && /^(0|[1-9][0-9]*)$/.test(lastB)) {
        return Number(lastB) - Number(lastA);
      }
    }
    return 0;
  });

  for (const path of sorted) {
    current = removeAtPath(current, path);
  }
  return { root: current, removed, missing };
}
