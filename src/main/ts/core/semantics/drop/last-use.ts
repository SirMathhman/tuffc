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
  const uses = blockUses(statements, result);
  if ((uses.kept.get(name) ?? index) > index) return statements.length;

  return Math.max(index, uses.referred.get(name) ?? index, uses.bareThis);
}

/** Where a block last refers to each name. The result of the block is at position statements.length. */
interface BlockUses {
  /** The last statement or result that reads or writes each name. */
  readonly referred: ReadonlyMap<string, number>;
  /** The last statement that keeps each name alive, or statements.length for a name the result refers to. */
  readonly kept: ReadonlyMap<string, number>;
  /** The last statement or result with a bare this, which reads every name in scope. */
  readonly bareThis: number;
}

/** The uses of each block already read. The tree does not change once parsed, so one reading serves every pass. */
const BLOCK_USES = new WeakMap<readonly Statement[], WeakMap<Expr, BlockUses>>();

/** Reads each statement of a block and its result once, the first time the block is asked about. */
function blockUses(statements: readonly Statement[], result: Expr): BlockUses {
  const byResult = BLOCK_USES.get(statements) ?? new WeakMap<Expr, BlockUses>();
  BLOCK_USES.set(statements, byResult);
  const known = byResult.get(result);
  if (known !== undefined) return known;

  const referred = new Map<string, number>();
  const kept = new Map<string, number>();
  let bareThis = -1;
  [...statements, result].forEach((node, position) => {
    const names = referredNames(node);
    for (const name of names) referred.set(name, position);

    const alive = new Set<string>();
    if (position === statements.length) for (const name of names) alive.add(name);
    else namesKeptAlive(node, alive, new Set(), false);
    for (const name of alive) kept.set(name, position);
    if (hasBareThis(node)) bareThis = position;
  });
  const uses = { referred, kept, bareThis };
  byResult.set(result, uses);

  return uses;
}

/** The names a tree refers to, by reading them or by writing them. */
function referredNames(node: unknown): ReadonlySet<string> {
  const names = new Set<string>();
  collectNames(node, names);
  collectWrites(node, names, new Set());

  return names;
}

/** Whether a tree has a bare this, at any depth. */
function hasBareThis(node: unknown, seen: Set<object> = new Set()): boolean {
  if (typeof node !== "object" || node === null || seen.has(node)) return false;

  seen.add(node);
  if ("kind" in node && node.kind === ExprKind.ThisScope) return true;

  return Object.values(node).some((child) => hasBareThis(child, seen));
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
