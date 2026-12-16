import {
  bytesSegment,
  type IEdit,
  type IOutputSink,
  type IWriteResult,
  segmentsFromEdits,
  type TOutputSegment,
  writeSegmentsAtomically,
} from "./files.ts";
import { readFileRangeSync } from "./reader.ts";
import {
  type JValue,
  serializeValue,
} from "./model.ts";
import {
  formatPointer,
  type TPath,
} from "./path.ts";
import {
  parseFile,
  type TContainerKind,
  type TScalarKind,
} from "./parser.ts";
import { ToolError, getErrorMessage } from "./result.ts";
import { isPathPrefix, pathsEqual } from "./path.ts";

export interface INodeInfo {
  pointer: string;
  kind: TContainerKind | TScalarKind;
  depth: number;
  /** Member start (key quote for object members) or value start. */
  start: number;
  valueStart: number;
  end: number;
  startLine: number;
  endLine: number;
}

export interface IChildInfo {
  pointer: string;
  segment: string;
  kind: TContainerKind | TScalarKind;
  start: number;
  valueStart: number;
  end: number;
  startLine: number;
  endLine: number;
}

export interface IContainerInfo extends INodeInfo {
  kind: TContainerKind;
  childCount: number;
  lastChildEnd: number | null;
  closeOffset: number;
  children: IChildInfo[];
  /** Offset of the comma that follows child i (length = childCount - 1). */
  commas: number[];
}

export interface IScanInfo {
  nodes: Map<string, INodeInfo>;
  parents: Map<string, IContainerInfo>;
}

/**
 * One full streaming validation/structure pass. It records only the requested
 * node and container paths, so memory use does not grow with unrelated parts
 * of the document (except a per-object duplicate-key set in the parser).
 */
export function collectStructure(
  filePath: string,
  nodePointers: ReadonlySet<string>,
  parentPointers: ReadonlySet<string>,
): IScanInfo {
  const nodes = new Map<string, INodeInfo>();
  const parents = new Map<string, IContainerInfo>();
  const openChildren = new Map<string, IChildInfo>();

  const visitor = {
    onContainerStart(
      path: readonly (string | number)[],
      kind: TContainerKind,
      start: { start: number; valueStart: number; startLine: number },
      depth: number,
    ) {
      const pointer = formatPointer(path);
      const parentPointer = path.length > 0 ? formatPointer(path.slice(0, -1)) : "";
      const parent = path.length > 0 ? parents.get(parentPointer) : undefined;
      if (parent && depth === parent.depth + 1) {
        const child: IChildInfo = {
          pointer,
          segment: String(path[path.length - 1]),
          kind,
          start: start.start,
          valueStart: start.valueStart,
          end: -1,
          startLine: start.startLine,
          endLine: start.startLine,
        };
        parent.children.push(child);
        openChildren.set(pointer, child);
      }
      if (nodePointers.has(pointer)) {
        nodes.set(pointer, {
          pointer,
          kind,
          depth,
          start: start.start,
          valueStart: start.valueStart,
          end: -1,
          startLine: start.startLine,
          endLine: start.startLine,
        });
      }
      if (parentPointers.has(pointer)) {
        parents.set(pointer, {
          pointer,
          kind,
          depth,
          start: start.start,
          valueStart: start.valueStart,
          end: -1,
          startLine: start.startLine,
          endLine: start.startLine,
          childCount: 0,
          lastChildEnd: null,
          closeOffset: -1,
          children: [],
          commas: [],
        });
      }
    },
    onScalar(
      path: readonly (string | number)[],
      kind: TScalarKind,
      _value: JValue,
      range: {
        start: number;
        valueStart: number;
        end: number;
        startLine: number;
        endLine: number;
      },
      depth: number,
    ) {
      const pointer = formatPointer(path);
      const parentPointer = path.length > 0 ? formatPointer(path.slice(0, -1)) : "";
      const parent = path.length > 0 ? parents.get(parentPointer) : undefined;
      if (parent && depth === parent.depth + 1) {
        parent.children.push({
          pointer,
          segment: String(path[path.length - 1]),
          kind,
          start: range.start,
          valueStart: range.valueStart,
          end: range.end,
          startLine: range.startLine,
          endLine: range.endLine,
        });
      }
      if (nodePointers.has(pointer)) {
        nodes.set(pointer, {
          pointer,
          kind,
          depth,
          start: range.start,
          valueStart: range.valueStart,
          end: range.end,
          startLine: range.startLine,
          endLine: range.endLine,
        });
      }
    },
    onContainerEnd(
      path: readonly (string | number)[],
      kind: TContainerKind,
      range: {
        start: number;
        valueStart: number;
        end: number;
        startLine: number;
        endLine: number;
      },
      childCount: number,
      lastChildEnd: number | null,
      _depth: number,
    ) {
      const pointer = formatPointer(path);
      const openChild = openChildren.get(pointer);
      if (openChild) {
        openChild.end = range.end;
        openChild.endLine = range.endLine;
        openChildren.delete(pointer);
      }
      const node = nodes.get(pointer);
      if (node) {
        node.end = range.end;
        node.endLine = range.endLine;
      }
      const parent = parents.get(pointer);
      if (parent) {
        parent.kind = kind;
        parent.end = range.end;
        parent.endLine = range.endLine;
        parent.childCount = childCount;
        parent.lastChildEnd = lastChildEnd;
        parent.closeOffset = range.end - 1;
      }
    },
    onComma(
      parentPath: readonly (string | number)[],
      offset: number,
      _depth: number,
    ) {
      const parentPointer = formatPointer(parentPath);
      const parent = parents.get(parentPointer);
      if (parent) parent.commas.push(offset);
    },
  };

  parseFile(filePath, visitor);
  return { nodes, parents };
}

/** Picks a stable prefix list for a target path: "" for root, then each prefix. */
function prefixPointers(path: TPath, includeTarget: boolean): string[] {
  const result: string[] = [];
  const limit = includeTarget ? path.length : Math.max(0, path.length - 1);
  for (let i = 0; i <= limit; i++) {
    result.push(formatPointer(path.slice(0, i)));
  }
  return result;
}

function pointerAt(path: TPath, length: number): string {
  return formatPointer(path.slice(0, length));
}

/** Infers the file's indentation unit from the first child or closing brace line. */
export function inferIndentUnit(filePath: string, container: IContainerInfo): string {
  const offset = container.children[0]?.start ?? Math.max(0, container.end - 1);
  const windowStart = Math.max(0, offset - 4096);
  let bytes: Uint8Array;
  try {
    bytes = readFileRangeSync(filePath, windowStart, offset);
  } catch {
    return "  ";
  }
  let lineStart = bytes.length - 1;
  while (lineStart >= 0 && bytes[lineStart] !== 0x0a) lineStart--;
  let indent = "";
  for (let i = lineStart + 1; i < bytes.length; i++) {
    const byte = bytes[i]!;
    if (byte === 0x20) indent += " ";
    else if (byte === 0x09) indent += "\t";
    else return "  ";
  }
  const depth = container.children.length > 0 ? container.depth + 1 : container.depth;
  if (depth <= 0 || indent.length === 0) return "  ";
  if (/^\t+$/.test(indent) && indent.length === depth) return "\t";
  if (/^ +$/.test(indent) && indent.length % depth === 0) {
    const unit = indent.slice(0, indent.length / depth);
    return unit.length > 0 ? unit : "  ";
  }
  return "  ";
}

function isMultiline(container: IContainerInfo): boolean {
  return container.startLine !== container.endLine;
}

function partsFromText(text: string): TOutputSegment[] {
  return [bytesSegment(text)];
}

function serializeReplacement(
  filePath: string,
  parent: IContainerInfo | undefined,
  value: JValue,
): TOutputSegment[] {
  if (parent && isMultiline(parent)) {
    const unit = inferIndentUnit(filePath, parent);
    return partsFromText(serializeValue(value, {
      pretty: true,
      indentUnit: unit,
      baseDepth: parent.depth + 1,
    }));
  }
  return partsFromText(serializeValue(value));
}

/** Creates the edit for replacing an existing node's value with a serialized JValue. */
export function planReplaceValue(
  filePath: string,
  target: TPath,
  value: JValue,
  scan?: IScanInfo,
): { edits: IEdit[]; node: INodeInfo } {
  const nodePointers = new Set(prefixPointers(target, true));
  const parentPointers = new Set(prefixPointers(target, false));
  const structure = scan ?? collectStructure(filePath, nodePointers, parentPointers);
  const targetPointer = formatPointer(target);
  const node = structure.nodes.get(targetPointer);
  if (!node) {
    throw new ToolError(
      "PATH_NOT_FOUND",
      `No value exists at path "${targetPointer || "/"}".`,
      { details: { path: targetPointer } },
    );
  }
  const parent = target.length > 0
    ? structure.parents.get(pointerAt(target, target.length - 1))
    : undefined;
  return {
    node,
    edits: [{
      start: node.valueStart,
      end: node.end,
      replacement: serializeReplacement(filePath, parent, value),
    }],
  };
}

/** Serializes replacement value bytes for a literal value. Exported for patch/test reuse. */
export function replacementBytesFor(
  filePath: string,
  target: TPath,
  value: JValue,
): TOutputSegment[] {
  const parentPointers = new Set(prefixPointers(target, false));
  const parentPointer = pointerAt(target, Math.max(0, target.length - 1));
  let parent: IContainerInfo | undefined;
  if (target.length > 0) {
    const scan = collectStructure(filePath, new Set(), parentPointers);
    parent = scan.parents.get(parentPointer);
  }
  return serializeReplacement(filePath, parent, value);
}

interface IInsertPlanOptions {
  /** Object key, or null when inserting into an array. */
  memberKey: string | null;
  /** Position in an array; undefined means append. */
  arrayIndex?: number;
  value?: JValue;
  rawParts?: TOutputSegment[];
}

function buildInsertPlan(
  filePath: string,
  container: IContainerInfo,
  options: IInsertPlanOptions,
): IEdit[] {
  const multiline = isMultiline(container);
  const unit = multiline ? inferIndentUnit(filePath, container) : "  ";
  const depth = container.depth;
  const childIndent = unit.repeat(depth + 1);
  const closeIndent = unit.repeat(depth);
  const isObject = container.kind === "object";
  const memberPrefix = isObject ? `${JSON.stringify(options.memberKey ?? "")}: ` : "";

  const makeValueParts = (): TOutputSegment[] => {
    if (options.value !== undefined) {
      return partsFromText(serializeValue(options.value, multiline
        ? { pretty: true, indentUnit: unit, baseDepth: depth + 1 }
        : {}));
    }
    return options.rawParts ?? [];
  };

  if (container.childCount === 0) {
    if (!isObject) {
      const index = options.arrayIndex ?? 0;
      if (index !== 0) {
        throw new ToolError(
          "INDEX_OUT_OF_RANGE",
          `An empty array only accepts index 0 (or "-" for add).`,
          { details: { index } },
        );
      }
    }
    const open = isObject ? "{" : "[";
    const close = isObject ? "}" : "]";
    const parts: TOutputSegment[] = [];
    if (multiline) {
      parts.push(bytesSegment(`${open}\n${childIndent}${memberPrefix}`));
      parts.push(...makeValueParts());
      parts.push(bytesSegment(`\n${closeIndent}${close}`));
    } else {
      parts.push(bytesSegment(`${open}${memberPrefix}`));
      parts.push(...makeValueParts());
      parts.push(bytesSegment(close));
    }
    return [{
      start: container.valueStart,
      end: container.end,
      replacement: parts,
    }];
  }

  if (isObject || options.arrayIndex === undefined || options.arrayIndex === container.children.length) {
    const offset = container.lastChildEnd;
    if (offset === null) {
      throw new ToolError("INTERNAL_ERROR", "Non-empty container has no last child offset.");
    }
    const before = multiline
      ? `,\n${childIndent}${memberPrefix}`
      : `, ${memberPrefix}`;
    return [{
      start: offset,
      end: offset,
      replacement: [...partsFromText(before), ...makeValueParts()],
    }];
  }

  if (!isObject) {
    const index = options.arrayIndex!;
    if (!Number.isInteger(index) || index < 0 || index >= container.children.length) {
      throw new ToolError(
        "INDEX_OUT_OF_RANGE",
        `Array insertion index ${index} is out of range (length ${container.children.length}).`,
        { details: { index, length: container.children.length } },
      );
    }
    const offset = container.children[index]!.start;
    const after = multiline ? `,\n${childIndent}` : ", ";
    return [{
      start: offset,
      end: offset,
      replacement: [...makeValueParts(), ...partsFromText(after)],
    }];
  }

  throw new ToolError("INTERNAL_ERROR", "Unreachable insertion plan state.");
}

/** Plans adding a literal JValue under a missing object key or array position. */
export function planInsertValue(
  filePath: string,
  container: IContainerInfo,
  options: { memberKey: string | null; arrayIndex?: number; value: JValue },
): IEdit[] {
  return buildInsertPlan(filePath, container, options);
}

/** Plans adding raw value segments (copy/move) under a missing key or array position. */
export function planInsertRaw(
  filePath: string,
  container: IContainerInfo,
  options: { memberKey: string | null; arrayIndex?: number; rawParts: TOutputSegment[] },
): IEdit[] {
  return buildInsertPlan(filePath, container, {
    memberKey: options.memberKey,
    arrayIndex: options.arrayIndex,
    rawParts: options.rawParts,
  });
}

function parseArrayInsertIndex(
  segment: string,
  pointer: string,
  allowDash: boolean,
  length: number,
): number {
  if (segment === "-") {
    if (allowDash) return length;
    throw new ToolError(
      "INVALID_INDEX",
      `"-" is only valid as an array append index in json_patch add, not in "${pointer}".`,
    );
  }
  if (!/^(0|[1-9][0-9]*)$/.test(segment)) {
    throw new ToolError(
      "INVALID_INDEX",
      `"${segment}" is not a valid array index at "${pointer || "/"}".`,
    );
  }
  const index = Number(segment);
  if (!Number.isSafeInteger(index)) {
    throw new ToolError("INVALID_INDEX", `Array index "${segment}" is too large.`);
  }
  if (index > length) {
    throw new ToolError(
      "INDEX_OUT_OF_RANGE",
      `Array index ${index} at "${pointer || "/"}" is out of range (length ${length}).`,
      { details: { path: pointer, index, length } },
    );
  }
  return index;
}

/**
 * json_set planning on a file. Replaces an existing value or, with
 * createParents, inserts a missing key (wrapping remaining segments in new
 * objects) or appends to an array when the index equals its length.
 */
export function planSetValue(
  filePath: string,
  target: TPath,
  value: JValue,
  createParents: boolean,
): IEdit[] {
  const nodePointers = new Set(prefixPointers(target, true));
  const parentPointers = new Set(prefixPointers(target, false));
  const scan = collectStructure(filePath, nodePointers, parentPointers);
  const targetPointer = formatPointer(target);
  const targetNode = scan.nodes.get(targetPointer);

  if (targetNode) {
    const parent = target.length > 0
      ? scan.parents.get(pointerAt(target, target.length - 1))
      : undefined;
    return [{
      start: targetNode.valueStart,
      end: targetNode.end,
      replacement: serializeReplacement(filePath, parent, value),
    }];
  }

  if (!createParents) {
    throw new ToolError(
      "PATH_NOT_FOUND",
      `No value exists at path "${targetPointer || "/"}".`,
      {
        details: { path: targetPointer },
        hint: "Pass createParents=true to create missing object containers and add the value.",
      },
    );
  }
  if (target.length === 0) {
    throw new ToolError("INTERNAL_ERROR", "The root path always exists.");
  }

  let existingLength = -1;
  let existingNode: INodeInfo | undefined;
  for (let i = target.length - 1; i >= 0; i--) {
    const candidate = scan.nodes.get(pointerAt(target, i));
    if (candidate) {
      existingLength = i;
      existingNode = candidate;
      break;
    }
  }
  if (!existingNode || existingLength < 0) {
    throw new ToolError("INTERNAL_ERROR", "No existing prefix found for a missing path.");
  }
  const existingPointer = pointerAt(target, existingLength);
  if (existingNode.kind !== "object" && existingNode.kind !== "array") {
    throw new ToolError(
      "TYPE_MISMATCH",
      `Cannot create a child under the ${existingNode.kind} at "${existingPointer || "/"}".`,
      {
        details: { path: existingPointer, actualType: existingNode.kind },
        hint: "createParents only creates missing object keys; it never replaces scalar values or array elements.",
      },
    );
  }
  const container = scan.parents.get(existingPointer);
  if (!container) {
    throw new ToolError("INTERNAL_ERROR", "Missing container info for an existing prefix.");
  }

  let wrapped: JValue = value;
  for (let j = target.length - 1; j > existingLength; j--) {
    const object = new Map<string, JValue>();
    object.set(target[j]!, wrapped);
    wrapped = object;
  }
  const segment = target[existingLength]!;

  if (container.kind === "object") {
    return planInsertValue(filePath, container, {
      memberKey: segment,
      value: wrapped,
    });
  }

  const index = parseArrayInsertIndex(
    segment,
    pointerAt(target, existingLength + 1),
    false,
    container.children.length,
  );
  if (index !== container.children.length) {
    throw new ToolError(
      "INDEX_OUT_OF_RANGE",
      `Array index ${index} at "${existingPointer || "/"}" is out of range for creation (length ${container.children.length}). Only index ${container.children.length} can be appended.`,
      { details: { path: existingPointer, index, length: container.children.length } },
    );
  }
  return planInsertValue(filePath, container, {
    memberKey: null,
    arrayIndex: index,
    value: wrapped,
  });
}

function deletionEdits(
  filePath: string,
  info: IContainerInfo,
  removed: Set<number>,
): IEdit[] {
  const count = info.children.length;
  if (removed.size === 0) return [];
  for (const index of removed) {
    if (index < 0 || index >= count) {
      throw new ToolError("INTERNAL_ERROR", "Removal index is out of range.");
    }
  }
  if (removed.size === count) {
    // Remove all interior bytes so the container collapses to {} or [].
    return [{
      start: info.valueStart + 1,
      end: info.closeOffset,
      replacement: [],
    }];
  }

  const edits: IEdit[] = [];
  let index = 0;
  while (index < count) {
    if (!removed.has(index)) {
      index++;
      continue;
    }
    const startIndex = index;
    while (index + 1 < count && removed.has(index + 1)) index++;
    const endIndex = index;

    if (endIndex < count - 1) {
      // There is a kept sibling after this run. Delete from just after the
      // previous kept comma (or after the opening brace/bracket) through the
      // comma following the run. This also removes the whitespace/indent that
      // belonged to the deleted members, leaving the kept member's own line.
      const trailingComma = info.commas[endIndex];
      if (trailingComma === undefined) {
        throw new ToolError("INTERNAL_ERROR", "Missing comma information for removal.");
      }
      const start = startIndex === 0
        ? info.valueStart + 1
        : (info.commas[startIndex - 1] ?? info.children[startIndex]!.start - 1) + 1;
      let end = trailingComma + 1;
      if (startIndex === 0 && info.startLine === info.endLine) {
        // Single-line container: after removing the leading member(s) there is
        // no previous comma, so also drop horizontal whitespace after the last
        // removed comma to avoid "[ 2, 3]" / "{ \"b\": 2}" artifacts.
        const probeEnd = Math.min(info.closeOffset, end + 1024);
        if (probeEnd > end) {
          try {
            const bytes = readFileRangeSync(filePath, end, probeEnd);
            let extra = 0;
            while (extra < bytes.length && (bytes[extra] === 0x20 || bytes[extra] === 0x09)) {
              extra++;
            }
            end += extra;
          } catch {
            // Formatting refinement only; leave the valid edit unchanged.
          }
        }
      }
      edits.push({
        start,
        end,
        replacement: [],
      });
    } else {
      // Trailing run with kept siblings before it: delete the preceding comma + the run.
      const comma = info.commas[startIndex - 1];
      if (comma === undefined) {
        throw new ToolError("INTERNAL_ERROR", "Missing preceding comma information for removal.");
      }
      edits.push({
        start: comma,
        end: info.children[count - 1]!.end,
        replacement: [],
      });
    }
    index++;
  }
  return edits;
}

/** Plans removing exact paths from a file. Returns which paths were missing. */
export function planRemovePaths(
  filePath: string,
  targets: readonly TPath[],
  _ignoreMissing: boolean,
): { edits: IEdit[]; missing: string[]; found: string[] } {
  if (targets.length === 0) return { edits: [], missing: [], found: [] };
  const nodePointers = new Set(targets.map((path) => formatPointer(path)));
  const parentPointers = new Set(
    targets.map((path) => formatPointer(path.slice(0, -1))),
  );
  const scan = collectStructure(filePath, nodePointers, parentPointers);
  const missing: string[] = [];
  const found: string[] = [];
  const groups = new Map<string, { info: IContainerInfo; removed: Set<number> }>();

  for (const target of targets) {
    const targetPointer = formatPointer(target);
    const node = scan.nodes.get(targetPointer);
    if (!node) {
      missing.push(targetPointer);
      continue;
    }
    const parentPointer = formatPointer(target.slice(0, -1));
    const info = scan.parents.get(parentPointer);
    if (!info) {
      throw new ToolError("INTERNAL_ERROR", "Missing parent container info for removal.");
    }
    const index = info.children.findIndex((child) => child.pointer === targetPointer);
    if (index < 0) {
      throw new ToolError("INTERNAL_ERROR", "Removed node is not a direct child of its parent.");
    }
    let group = groups.get(parentPointer);
    if (!group) {
      group = { info, removed: new Set() };
      groups.set(parentPointer, group);
    }
    group.removed.add(index);
    found.push(targetPointer);
  }

  const edits: IEdit[] = [];
  for (const group of groups.values()) {
    edits.push(...deletionEdits(filePath, group.info, group.removed));
  }
  return { edits, missing, found };
}

/** Validates and prepares RFC 6902 removal targets (non-root, distinct, non-overlapping). */
export function validateRemovalPaths(paths: readonly TPath[]): void {
  const seen = new Set<string>();
  for (const path of paths) {
    if (path.length === 0) {
      throw new ToolError(
        "CANNOT_REMOVE_ROOT",
        "The root document cannot be removed.",
      );
    }
    const pointer = formatPointer(path);
    if (seen.has(pointer)) {
      throw new ToolError(
        "PATCH_CONFLICT",
        `Path "${pointer}" appears more than once in the same operation.`,
        { details: { path: pointer } },
      );
    }
    seen.add(pointer);
  }
  for (let i = 0; i < paths.length; i++) {
    for (let j = 0; j < paths.length; j++) {
      if (i === j) continue;
      if (isPathPrefix(paths[i]!, paths[j]!)) {
        throw new ToolError(
          "PATCH_CONFLICT",
          `Removal paths "${formatPointer(paths[i]!)}" and "${formatPointer(paths[j]!)}" overlap. Removing a value together with one of its descendants is ambiguous.`,
          { details: { first: formatPointer(paths[i]!), second: formatPointer(paths[j]!) } },
        );
      }
    }
  }
}

export interface IAddRawResult {
  edits: IEdit[];
  existing: boolean;
}

/**
 * RFC 6902 add with raw replacement segments (used by copy/move and by literal
 * values serialized compactly). Array add inserts before the indexed element.
 */
export function planAddRaw(
  filePath: string,
  target: TPath,
  rawParts: TOutputSegment[],
  allowMissingParents = false,
): IAddRawResult {
  if (target.length === 0) {
    const scan = collectStructure(filePath, new Set([""]), new Set());
    const root = scan.nodes.get("");
    if (!root) throw new ToolError("INTERNAL_ERROR", "Root node was not found.");
    return {
      existing: true,
      edits: [{ start: root.valueStart, end: root.end, replacement: rawParts }],
    };
  }

  const nodePointers = new Set(prefixPointers(target, true));
  const parentPointers = new Set(prefixPointers(target, false));
  const scan = collectStructure(filePath, nodePointers, parentPointers);
  const targetPointer = formatPointer(target);
  const parentPointer = pointerAt(target, target.length - 1);
  const parentNode = scan.nodes.get(parentPointer);
  if (!parentNode) {
    if (allowMissingParents) {
      throw new ToolError("INTERNAL_ERROR", "allowMissingParents is not implemented for RFC add.");
    }
    throw new ToolError(
      "PATH_NOT_FOUND",
      `The parent path "${parentPointer || "/"}" does not exist; add does not create parent containers.`,
      { details: { path: targetPointer, parent: parentPointer } },
    );
  }
  if (parentNode.kind !== "object" && parentNode.kind !== "array") {
    throw new ToolError(
      "TYPE_MISMATCH",
      `The parent of "${targetPointer}" is a scalar, not an object or array.`,
      { details: { path: parentPointer, actualType: parentNode.kind } },
    );
  }
  const parentInfo = scan.parents.get(parentPointer);
  if (!parentInfo) {
    throw new ToolError("INTERNAL_ERROR", "Missing parent container information for add.");
  }
  const segment = target[target.length - 1]!;

  if (parentNode.kind === "object") {
    const existing = scan.nodes.get(targetPointer);
    if (existing) {
      return {
        existing: true,
        edits: [{
          start: existing.valueStart,
          end: existing.end,
          replacement: rawParts,
        }],
      };
    }
    return {
      existing: false,
      edits: planInsertRaw(filePath, parentInfo, {
        memberKey: segment,
        rawParts,
      }),
    };
  }

  const index = parseArrayInsertIndex(segment, targetPointer, true, parentInfo.children.length);
  return {
    existing: false,
    edits: planInsertRaw(filePath, parentInfo, {
      memberKey: null,
      arrayIndex: index === parentInfo.children.length ? undefined : index,
      rawParts,
    }),
  };
}

/** RFC 6902 replace with a literal JValue (must exist). */
export function planReplaceStrict(
  filePath: string,
  target: TPath,
  value: JValue,
): IEdit[] {
  return planReplaceValue(filePath, target, value).edits;
}

/** RFC 6902 add with a literal JValue (pretty-aware). */
export function planAddValue(
  filePath: string,
  target: TPath,
  value: JValue,
): IEdit[] {
  if (target.length === 0) {
    return planReplaceStrict(filePath, target, value);
  }
  const nodePointers = new Set(prefixPointers(target, true));
  const parentPointers = new Set(prefixPointers(target, false));
  const scan = collectStructure(filePath, nodePointers, parentPointers);
  const targetPointer = formatPointer(target);
  const parentPointer = pointerAt(target, target.length - 1);
  const parentNode = scan.nodes.get(parentPointer);
  if (!parentNode) {
    throw new ToolError(
      "PATH_NOT_FOUND",
      `The parent path "${parentPointer || "/"}" does not exist; add does not create parent containers.`,
      { details: { path: targetPointer, parent: parentPointer } },
    );
  }
  if (parentNode.kind !== "object" && parentNode.kind !== "array") {
    throw new ToolError(
      "TYPE_MISMATCH",
      `The parent of "${targetPointer}" is a scalar, not an object or array.`,
      { details: { path: parentPointer, actualType: parentNode.kind } },
    );
  }
  const parentInfo = scan.parents.get(parentPointer);
  if (!parentInfo) throw new ToolError("INTERNAL_ERROR", "Missing parent info for add.");
  const segment = target[target.length - 1]!;

  if (parentNode.kind === "object") {
    const existing = scan.nodes.get(targetPointer);
    if (existing) {
      return [{
        start: existing.valueStart,
        end: existing.end,
        replacement: serializeReplacement(filePath, parentInfo, value),
      }];
    }
    return planInsertValue(filePath, parentInfo, { memberKey: segment, value });
  }

  const index = parseArrayInsertIndex(segment, targetPointer, true, parentInfo.children.length);
  return planInsertValue(filePath, parentInfo, {
    memberKey: null,
    arrayIndex: index === parentInfo.children.length ? undefined : index,
    value,
  });
}

/** Captures the JValue at a path. Memory is proportional to the captured subtree. */
export function captureValue(
  filePath: string,
  target: TPath,
): { found: boolean; value?: JValue } {
  const targetPointer = formatPointer(target);
  let found = false;
  let inTarget = false;
  let targetDepth = 0;
  let hasRoot = false;
  let root: JValue | undefined;
  const stack: (JValue[] | Map<string, JValue>)[] = [];

  const attach = (path: readonly (string | number)[], value: JValue) => {
    if (stack.length === 0) {
      root = value;
      hasRoot = true;
      return;
    }
    const parent = stack[stack.length - 1]!;
    if (Array.isArray(parent)) parent.push(value);
    else parent.set(String(path[path.length - 1]), value);
  };

  const visitor = {
    onContainerStart(
      path: readonly (string | number)[],
      kind: TContainerKind,
      start: { start: number; valueStart: number; startLine: number },
      depth: number,
    ) {
      if (!found) {
        if (formatPointer(path) === targetPointer) {
          found = true;
          inTarget = true;
          targetDepth = depth;
          const container: JValue[] | Map<string, JValue> = kind === "object" ? new Map() : [];
          attach(path, container);
          stack.push(container);
        }
        return;
      }
      if (!inTarget) return;
      const container: JValue[] | Map<string, JValue> = kind === "object" ? new Map() : [];
      attach(path, container);
      stack.push(container);
      void start;
    },
    onScalar(
      path: readonly (string | number)[],
      _kind: TScalarKind,
      value: JValue,
      _range: unknown,
      _depth: number,
    ) {
      if (!found) {
        if (formatPointer(path) === targetPointer) {
          found = true;
          root = value;
          hasRoot = true;
          throw new StopCapture();
        }
        return;
      }
      if (inTarget) attach(path, value);
    },
    onContainerEnd(
      path: readonly (string | number)[],
      _kind: TContainerKind,
      _range: unknown,
      _childCount: number,
      _lastChildEnd: number | null,
      depth: number,
    ) {
      if (!inTarget) return;
      stack.pop();
      if (found && depth === targetDepth && formatPointer(path) === targetPointer) {
        inTarget = false;
        throw new StopCapture();
      }
    },
  };

  try {
    parseFile(filePath, visitor);
  } catch (error) {
    if (!(error instanceof StopCapture)) throw error;
  }
  if (!found || !hasRoot) return { found };
  return { found: true, value: root };
}

class StopCapture extends Error {}

/** Applies planned edits to a new file, streaming untouched source ranges. */
export function applyEditsToFile(
  sourcePath: string,
  edits: readonly IEdit[],
  targetPath: string,
  options: { mode?: number } = {},
): IWriteResult {
  if (edits.length === 0) {
    throw new ToolError("INTERNAL_ERROR", "applyEditsToFile requires at least one edit.");
  }
  let sourceSize: number;
  try {
    sourceSize = Deno.statSync(sourcePath).size;
  } catch (error) {
    throw new ToolError("FILE_IO_ERROR", `Could not stat "${sourcePath}": ${getErrorMessage(error)}`);
  }
  return writeSegmentsAtomically(
    sourcePath,
    segmentsFromEdits(sourceSize, edits),
    targetPath,
    options,
  );
}

export { pathsEqual };
