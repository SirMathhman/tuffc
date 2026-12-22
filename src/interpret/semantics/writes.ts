// The names a tree of syntax writes, the names it refers to, and the mode of a fn that writes them.
import { ExprKind, StatementKind, type Expr, type Statement } from "../syntax/ast.ts";
import { FnMode } from "../syntax/ast-kinds.ts";
import { operatorExpansion, structDropKey } from "./struct-equality.ts";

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
  // A method call may change the receiver it is called on, so the receiver counts as written: it is taken as &mut, and the
  // call is not known to be read-only until the method is checked.
  if ("kind" in node && node.kind === ExprKind.Call && "receiver" in node && typeof node.receiver === "string") written.add(node.receiver);
  // A struct value is dropped by its drop, so building one calls that drop, which may write names.
  if ("kind" in node && node.kind === ExprKind.Struct && "type" in node && typeof node.type === "object" && node.type !== null && "name" in node.type) {
    callees.add(structDropKey(String(node.type.name)));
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
 * The mode of a fn that writes these names: FnMut when it writes a name outside it, which is not one of its
 * parameters, and Fn otherwise. isOutside tells whether a name is a variable of the scope the fn was written in.
 */
export function modeOfWrites(written: Iterable<string>, params: readonly string[], isOutside: (name: string) => boolean): FnMode {
  for (const name of written) {
    if (!params.includes(name) && isOutside(name)) return FnMode.FnMut;
  }

  return FnMode.Fn;
}
