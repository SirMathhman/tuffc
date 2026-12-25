// The names that a tree of syntax reads: each identifier, each reference to a name, and the receiver of each method call.
import { isPlaceholder, placeholderPosition } from "../nodes/ast-kinds.ts";
import { ExprKind } from "./ast.ts";

/**
 * Finds the names a tree reads, at any depth: an identifier, the name a reference takes, and the receiver of a method call,
 * which is written as text, as the callee of a call is. seen holds the objects already visited, so a struct that reaches itself ends the walk.
 */
export function collectNames(node: unknown, names: Set<string>, seen: Set<object> = new Set()): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node) collectNames(child, names, seen);

    return;
  }

  if ("kind" in node && (node.kind === ExprKind.Identifier || node.kind === ExprKind.Ref) && "name" in node && typeof node.name === "string") names.add(node.name);
  // NAME.f(...) names its receiver as text, not as an identifier, and so does NAME(...) its callee, which may be a function value.
  if ("kind" in node && node.kind === ExprKind.Call) {
    if ("receiver" in node && typeof node.receiver === "string") names.add(node.receiver);
    else if ("name" in node && typeof node.name === "string") names.add(node.name);
  }
  for (const child of Object.values(node)) collectNames(child, names, seen);
}

/** Finds the fields that a tree reads from the receiver named, such as x in P.this.x, at any depth. */
export function collectFieldReads(node: unknown, receiver: string, names: Set<string>, seen: Set<object> = new Set()): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if ("kind" in node && node.kind === ExprKind.Field && "name" in node && typeof node.name === "string" && "target" in node) {
    const target = node.target;
    if (typeof target === "object" && target !== null && "name" in target && target.name === receiver) names.add(node.name);
  }
  for (const child of Object.values(node)) collectFieldReads(child, receiver, names, seen);
}

/**
 * Finds what a tree reads as "_" and what its closures take, at any depth. seen holds the objects already visited.
 */
function collectPlaceholders(node: unknown, read: Set<string>, taken: Set<string>, seen: Set<object>): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if ("name" in node && typeof node.name === "string" && isPlaceholder(node.name) && "kind" in node) read.add(node.name);
  if ("receiver" in node && typeof node.receiver === "string" && isPlaceholder(node.receiver)) read.add(node.receiver);
  if ("kind" in node && node.kind === ExprKind.Lambda && "params" in node && Array.isArray(node.params)) {
    for (const param of node.params) {
      if (typeof param === "object" && param !== null && "name" in param && typeof param.name === "string") taken.add(param.name);
    }
  }
  for (const child of Object.values(node)) collectPlaceholders(child, read, taken, seen);
}

/** The placeholders that a tree reads and no closure in it takes, in the order they are written. */
export function freePlaceholders(node: unknown): readonly string[] {
  const read = new Set<string>();
  const taken = new Set<string>();
  collectPlaceholders(node, read, taken, new Set());
  return [...read].filter((name) => !taken.has(name)).sort((a, b) => placeholderPosition(a) - placeholderPosition(b));
}
