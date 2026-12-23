// The names a tree of syntax writes, the names it refers to, and the mode of a fn that writes them.
import { ARRAY_FAMILY, structFamily } from "../types/drop-keys.ts";
import { ExprKind, StatementKind, type Expr, type Statement } from "../../syntax/base/ast.ts";
import { FnMode } from "../../syntax/nodes/ast-kinds.ts";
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
  // A method call may change the receiver it is called on, so the receiver counts as written: it is taken as &mut, and the
  // call is not known to be read-only until the method is checked.
  if ("kind" in node && node.kind === ExprKind.Call && "receiver" in node && typeof node.receiver === "string") written.add(node.receiver);
  // A struct value is dropped by its drop, so building one calls that drop, which may write names.
  if ("kind" in node && node.kind === ExprKind.Struct && "type" in node && typeof node.type === "object" && node.type !== null && "id" in node.type) {
    callees.add(structFamily(String(node.type.id)));
  }
  if ("kind" in node && node.kind === ExprKind.Array) callees.add(ARRAY_FAMILY);

  for (const child of Object.values(node)) collectWrites(child, written, callees, seen);
}

/** Keys of a node that hold types. A type holds no writes, and a struct's methods may lead back to the struct, so these are not walked. */
const TYPE_KEYS: ReadonlySet<string> = new Set(["type", "returnType", "annotation", "typeArgs", "typeBounds", "named", "shape"]);

/**
 * The names a body writes that are not declared inside it before the write, so they are names of the scope that holds the body.
 * A write to a name that the body declares, by a let or a parameter in scope of the write, writes that declaration instead.
 */
export function outerWrites(body: unknown, declared: ReadonlySet<string>): Set<string> {
  const written = new Set<string>();
  walkOuter(body, declared, written);

  return written;
}

/** The name that a statement declares for the statements after it in its list, or undefined. */
function declaredName(stmt: unknown): string | undefined {
  if (typeof stmt !== "object" || stmt === null || !("kind" in stmt)) return undefined;
  if (stmt.kind === StatementKind.Let && "name" in stmt && typeof stmt.name === "string") return stmt.name;

  return undefined;
}

/** The names that a fn, a closure, or a for loop binds for its body. */
function boundBy(node: object): readonly string[] {
  if (!("kind" in node)) return [];
  if ((node.kind === StatementKind.Fn || node.kind === StatementKind.OutFn || node.kind === ExprKind.Lambda) && "params" in node && Array.isArray(node.params)) {
    return node.params.flatMap((param: unknown) => (typeof param === "object" && param !== null && "name" in param && typeof param.name === "string" ? [param.name] : []));
  }
  if (node.kind === StatementKind.For && "name" in node && typeof node.name === "string") return [node.name];

  return [];
}

function walkOuter(node: unknown, shadow: ReadonlySet<string>, written: Set<string>): void {
  if (typeof node !== "object" || node === null) return;

  const expansion = operatorExpansion(node);
  if (expansion !== undefined) walkOuter(expansion, shadow, written);

  if (Array.isArray(node)) {
    // A let shadows its name for the statements after it in the same list.
    let scope = shadow;
    for (const child of node) {
      walkOuter(child, scope, written);
      const name = declaredName(child);
      if (name !== undefined) scope = new Set([...scope, name]);
    }

    return;
  }

  if ("kind" in node && "name" in node && typeof node.name === "string" && (node.kind === StatementKind.Assign || node.kind === StatementKind.AssignElement) && !shadow.has(node.name)) written.add(node.name);
  if ("kind" in node && node.kind === ExprKind.Call && "receiver" in node && typeof node.receiver === "string" && !shadow.has(node.receiver)) written.add(node.receiver);

  // A for loop's iterable is read where the loop is, and only its body sees the loop's name.
  if ("kind" in node && node.kind === StatementKind.For && "iterable" in node && "body" in node) {
    walkOuter(node.iterable, shadow, written);
    walkOuter(node.body, new Set([...shadow, ...boundBy(node)]), written);

    return;
  }

  const bound = boundBy(node);
  const inner = bound.length === 0 ? shadow : new Set([...shadow, ...bound]);
  for (const [key, child] of Object.entries(node)) {
    if (!TYPE_KEYS.has(key)) walkOuter(child, inner, written);
  }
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
