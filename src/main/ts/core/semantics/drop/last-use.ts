// Where a block drops the value of a name: the last statement or result that refers to the name.
import { ExprKind, StatementKind, type Expr, type Statement } from "../../syntax/base/ast.ts";
import { collectNames } from "../../syntax/base/names.ts";
import { collectWrites } from "../state/writes.ts";

/**
 * The position at which a block drops the value of a name that its let at index gives: the index of the last statement
 * after it that refers to the name. A refer in the result of the block lasts to the end, at statements.length, and so does
 * a statement that keeps the name alive: a reference to it, a closure or fn that refers to it, or a method call on it
 * (which may borrow it). With no later refer the position is index, so the value is dropped right after the let.
 */
export function lastUse(name: string, statements: readonly Statement[], index: number, result: Expr): number {
  if (refers(result, name) || statements.slice(index + 1).some((stmt) => keepsAlive(stmt, name))) return statements.length;

  for (let position = statements.length - 1; position > index; position -= 1) {
    const statement = statements[position];
    if (statement !== undefined && refers(statement, name)) return position;
  }

  return index;
}

/**
 * Whether a tree refers to a name, by reading it or by writing it. A bare this reads every name in scope, so it refers to
 * each of them.
 */
function refers(node: unknown, name: string): boolean {
  const names = new Set<string>();
  collectNames(node, names);
  const written = new Set<string>();
  collectWrites(node, written, new Set());
  return hasBareThis(node) || names.has(name) || written.has(name);
}

/** Whether a tree has a bare this, at any depth. */
function hasBareThis(node: unknown, seen: Set<object> = new Set()): boolean {
  if (typeof node !== "object" || node === null || seen.has(node)) return false;

  seen.add(node);
  if ("kind" in node && node.kind === ExprKind.ThisScope) return true;

  return Object.values(node).some((child) => hasBareThis(child, seen));
}

/** Whether a tree keeps a name alive to the end of its block, as the statements described at lastUse do. */
function keepsAlive(node: unknown, name: string): boolean {
  const names = new Set<string>();
  namesKeptAlive(node, names, new Set(), false);
  return names.has(name);
}

/**
 * The names that a tree keeps alive: every name below a lambda, a reference, or a fn declaration, and the receiver of
 * every method call.
 */
function namesKeptAlive(node: unknown, names: Set<string>, seen: Set<object>, inside: boolean): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node) namesKeptAlive(child, names, seen, inside);

    return;
  }

  if ("kind" in node && node.kind === ExprKind.Call && "receiver" in node && typeof node.receiver === "string") names.add(node.receiver);

  const closed = inside || ("kind" in node && KEEPS_ALIVE.has(node.kind));
  if (closed && "name" in node && typeof node.name === "string") names.add(node.name);
  for (const child of Object.values(node)) namesKeptAlive(child, names, seen, closed);
}

/** The kinds of expression and statement whose names are kept alive: a lambda, a reference, and a fn declaration. */
const KEEPS_ALIVE: ReadonlySet<unknown> = new Set([ExprKind.Lambda, ExprKind.Ref, StatementKind.Fn, StatementKind.OutFn]);

/** The names a statement declares whose values it may own. */
export function declaredNames(stmt: Statement): readonly string[] {
  if (stmt.kind === StatementKind.Let) return [stmt.name];
  if (stmt.kind !== StatementKind.LetPattern || stmt.test === true) return [];

  return stmt.pattern.parts.flatMap((part) => (part.name === undefined ? [] : [part.name]));
}
