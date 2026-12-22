// The names a tree of syntax writes, the names it refers to, and the mode of a fn that writes them.
import { ExprKind, StatementKind, type Expr, type Statement } from "../syntax/ast.ts";
import { FnMode } from "../syntax/ast-kinds.ts";
import { operatorExpansion } from "./struct-equality.ts";

/**
 * Finds the names a tree writes and the functions it calls, at any depth. It visits every
 * property, so no statement or expression kind can be left out.
 */
// A struct type can reach itself through its methods, so each object is visited once, which keeps the walk finite.
export function collectWrites(node: unknown, written: Set<string>, callees: Set<string>, seen: Set<object> = new Set()): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  // An operator the checker read as another expression writes what that expression writes.
  const expansion = operatorExpansion(node);
  if (expansion !== undefined) collectWrites(expansion, written, callees, seen);

  if (Array.isArray(node)) {
    for (const child of node) collectWrites(child, written, callees, seen);

    return;
  }

  if ("kind" in node && "name" in node && typeof node.name === "string") {
    if (node.kind === StatementKind.Assign || node.kind === StatementKind.AssignElement) written.add(node.name);
    if (node.kind === ExprKind.Call) callees.add(node.name);
  }

  for (const child of Object.values(node)) collectWrites(child, written, callees, seen);
}

/** Finds the names a tree refers to by an identifier, at any depth. */
export function collectNames(node: unknown, names: Set<string>, seen: Set<object> = new Set()): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node) collectNames(child, names, seen);

    return;
  }

  if ("kind" in node && node.kind === ExprKind.Identifier && "name" in node && typeof node.name === "string") names.add(node.name);
  // NAME.f(...) names its receiver as text, not as an identifier.
  if ("kind" in node && node.kind === ExprKind.Call && "receiver" in node && typeof node.receiver === "string") names.add(node.receiver);
  for (const child of Object.values(node)) collectNames(child, names, seen);
}

/**
 * The names a tree writes, directly or through the fns it calls. calleeWrites gives the names that a called fn
 * writes, or undefined when it is not known.
 */
export function writesThrough(node: unknown, calleeWrites: (name: string) => Iterable<string> | undefined): Set<string> {
  const written = new Set<string>();
  const callees = new Set<string>();
  collectWrites(node, written, callees);
  for (const callee of callees) {
    for (const name of calleeWrites(callee) ?? []) written.add(name);
  }

  return written;
}

/**
 * The position at which a block drops the value of a name that its let at index gives: the index of the last statement
 * after it that refers to the name. A refer in the result of the block, or inside a closure, lasts to the end, at
 * statements.length. With no later refer the position is index, so the value is dropped right after the let.
 */
export function lastUse(name: string, statements: readonly Statement[], index: number, result: Expr): number {
  if (refers(result, name) || statements.slice(index + 1).some((stmt) => inClosure(stmt, name))) return statements.length;

  for (let position = statements.length - 1; position > index; position -= 1) {
    const statement = statements[position];
    if (statement !== undefined && refers(statement, name)) return position;
  }

  return index;
}

/** Whether a tree refers to a name, by reading it or by writing it. */
function refers(node: unknown, name: string): boolean {
  const names = new Set<string>();
  collectNames(node, names);
  const written = new Set<string>();
  collectWrites(node, written, new Set());
  return names.has(name) || written.has(name);
}

/** Whether a tree refers to a name inside a closure. */
function inClosure(node: unknown, name: string): boolean {
  const names = new Set<string>();
  namesInClosures(node, names, new Set(), false);
  return names.has(name);
}

/** The names that a tree gives inside a closure: every name of a node below a lambda. */
function namesInClosures(node: unknown, names: Set<string>, seen: Set<object>, inside: boolean): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node) namesInClosures(child, names, seen, inside);

    return;
  }

  const closed = inside || ("kind" in node && node.kind === ExprKind.Lambda);
  if (closed && "name" in node && typeof node.name === "string") names.add(node.name);
  for (const child of Object.values(node)) namesInClosures(child, names, seen, closed);
}

/**
 * The mode of a fn that writes these names: FnMut when it writes a name outside it, which is not one of its
 * parameters, and Fn otherwise. isOutside tells whether a name is a variable of the scope the fn was written in.
 */
export function modeOfWrites(written: Iterable<string>, params: readonly string[], isOutside: (name: string) => boolean): FnMode {
  for (const name of written) {
    if (!params.includes(name) && isOutside(name)) return FnMode.FnMut;
  }

  return FnMode.Fn;
}
