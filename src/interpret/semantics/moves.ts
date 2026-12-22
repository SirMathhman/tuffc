import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { kindOf } from "./check.ts";
import { signatureKey, signatureOf, type FnSignature, type NameKind, type NameKinds } from "./functions.ts";
import {
  EventKind,
  borrowConflicts,
  type AccessEvent,
  type Borrower,
  type FlowEvent,
  type UseEvent,
} from "./borrow-conflicts.ts";
import { isScalarKind, type Kind } from "./types/operate.ts";
import {
  ExprKind,
  StatementKind,
  type AssignDerefStatement,
  type AssignElementStatement,
  type AssignStatement,
  type Expr,
  type IfExpr,
  type IfStatement,
  type IndexExpr,
  type LetRefStatement,
  type MatchExpr,
  type Statement,
  type WhileStatement,
} from "../syntax/ast.ts";

/**
 * A name in scope for the move check: the id of the binding it names, the kind
 * of its value, and, for a reference, the id of the array it borrows and
 * whether the borrow is &mut.
 */
interface Entry {
  readonly id: number;
  readonly kind: Kind | undefined;
  readonly borrows: number | undefined;
  readonly writable: boolean;
  /** Set for a declared function, stored under its signature key. */
  readonly signature?: FnSignature;
}

/**
 * The paths each binding has moved out of. "" is the whole array; "0" and "0.1"
 * are the elements that were moved out by index.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the moved sets are copied when they change, never mutated in place
type Moved = ReadonlyMap<number, ReadonlySet<string>>;

/**
 * What the move check knows at one point: the names in scope, which paths have
 * moved, the next binding id, and the events so far. Ids keep shadowed names apart.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the flow is copied at each step, never mutated in place
interface Flow {
  readonly scope: ReadonlyMap<string, Entry>;
  readonly moved: Moved;
  readonly next: number;
  readonly events: readonly FlowEvent[];
}

/** An index chain such as a[i][j]: the expression it starts from, and the indexes from the outside in. */
// eslint-disable-next-line functional/type-declaration-immutability -- the index list is built once from the tree and never mutated
interface IndexChain {
  readonly root: Expr;
  readonly indexes: readonly Expr[];
}

const START: Flow = { scope: new Map(), moved: new Map(), next: 0, events: [] };

function isArray(kind: Kind | undefined): boolean {
  return kind !== undefined && !isScalarKind(kind);
}

function kindsOf(flow: Flow): NameKinds {
  return new Map([...flow.scope].map(([name, entry]): [string, NameKind] => [name, entry.signature ?? entry.kind]));
}

function usable(flow: Flow, id: number): boolean {
  return (flow.moved.get(id)?.size ?? 0) === 0;
}

function withMoved(flow: Flow, id: number, paths: ReadonlySet<string>): Flow {
  return { ...flow, moved: new Map(flow.moved).set(id, paths) };
}

function withEvent(flow: Flow, event: FlowEvent): Flow {
  return { ...flow, events: [...flow.events, event] };
}

/** The flow after a block or branch ends: its names go out of scope, but what it did stays. */
function leave(outer: Flow, inner: Flow): Flow {
  return { scope: outer.scope, moved: inner.moved, next: inner.next, events: inner.events };
}

/**
 * The flow after two alternative paths join. base is the flow where they split,
 * and b's events after base follow a's. A path moved on either side is possibly moved.
 */
function merge(base: Flow, a: Flow, b: Flow): Flow {
  const ids = new Set([...a.moved.keys(), ...b.moved.keys()]);
  const moved = new Map(
    [...ids].map((id): [number, ReadonlySet<string>] => [
      id,
      new Set([...(a.moved.get(id) ?? []), ...(b.moved.get(id) ?? [])]),
    ]),
  );
  return {
    scope: a.scope,
    moved,
    next: Math.max(a.next, b.next),
    events: [...a.events, ...b.events.slice(base.events.length)],
  };
}

/** The references that borrow the binding with this id, as they are visible now. */
function borrowersOf(flow: Flow, id: number): readonly Borrower[] {
  return [...flow.scope]
    .filter(([, entry]) => entry.borrows === id)
    .map(([name, entry]): Borrower => ({ id: entry.id, name, writable: entry.writable }));
}

/** An access to the binding with this id, recorded with the borrows that are visible at it. */
function accessAt(flow: Flow, name: string, id: number, write: boolean, moving: boolean): AccessEvent {
  return { kind: EventKind.Access, name, write, moving, borrowers: borrowersOf(flow, id) };
}

/**
 * The error for a use of a moved name. path is the moved path: "" for the whole
 * array, or an element path such as "1" or "0.1", whose fix reassigns that element.
 */
function useAfterMove(source: string, name: string, path: string, through: boolean): InterpretTuffError {
  if (through) {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} refers to an array that was moved, so the reference cannot be used`,
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = [1];, or stop using it after the move.`,
    );
  }
  if (path === "") {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} was moved, so its array cannot be used until it is given a new value`,
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = [1];, or stop using it after the move.`,
    );
  }

  const indexes = path.split(".").map((index) => `[${index}]`).join("");
  return interpretError(
    InterpretTuffReason.UseAfterMove,
    FILES.moves,
    echoInput(source),
    `${echoInput(name)}${indexes} was moved out of ${echoInput(name)}, so ${echoInput(name)} cannot be used until ${echoInput(name)}${indexes} is given a new value`,
    `give ${echoInput(name)}${indexes} a new value, such as ${echoInput(name)}${indexes} = ...;, which makes ${echoInput(name)} usable again, or stop using ${echoInput(name)} after the move.`,
  );
}

/** The first moved path of a binding. The caller has checked that the set is not empty. */
function firstPath(paths: ReadonlySet<string> | undefined): string {
  return [...(paths ?? [])][0] ?? "";
}

/** The error when a name cannot be used because its array was moved, or a reference's array was. */
function accessProblem(source: string, name: string, entry: Entry, flow: Flow): InterpretTuffError | undefined {
  if (!usable(flow, entry.id)) return useAfterMove(source, name, firstPath(flow.moved.get(entry.id)), false);
  if (entry.borrows !== undefined && !usable(flow, entry.borrows)) return useAfterMove(source, name, "", true);

  return undefined;
}

/** The moved path of an index chain of literal indexes, such as "0.1", or undefined when an index is not a literal. */
function literalPath(indexes: readonly Expr[]): string | undefined {
  return indexes.reduce<string | undefined>((path, index) => {
    if (path === undefined || index.kind !== ExprKind.Literal) return undefined;

    return path === "" ? index.value.toString() : `${path}.${index.value}`;
  }, "");
}

/** Splits an index chain into the expression it starts from and its indexes. */
function chainOf(expr: Expr): IndexChain {
  if (expr.kind !== ExprKind.Index) return { root: expr, indexes: [] };

  const inner = chainOf(expr.target);
  return { root: inner.root, indexes: [...inner.indexes, expr.index] };
}

/** Walks an expression. When moving, a whole array used as the value is moved out of its name. */
function walkExpr(source: string, expr: Expr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  if (expr.kind === ExprKind.Literal || expr.kind === ExprKind.Boolean) return ok(flow);
  if (expr.kind === ExprKind.Identifier) return walkName(source, expr.name, flow, moving);
  if (expr.kind === ExprKind.Deref) return walkName(source, expr.name, flow, false);
  if (expr.kind === ExprKind.Index) return walkIndex(source, expr, flow, moving);
  if (expr.kind === ExprKind.Not) return walkExpr(source, expr.operand, flow, false);
  if (expr.kind === ExprKind.Is) return walkExpr(source, expr.operand, flow, false);
  if (expr.kind === ExprKind.Binary) {
    const left = walkExpr(source, expr.left, flow, false);
    if (!left.ok) return left;

    return walkExpr(source, expr.right, left.value, false);
  }
  if (expr.kind === ExprKind.Block) {
    const inner = walkStatements(source, expr.statements, flow);
    if (!inner.ok) return inner;

    const result = walkExpr(source, expr.result, inner.value, moving);
    if (!result.ok) return result;

    return ok(leave(flow, result.value));
  }
  if (expr.kind === ExprKind.If) return walkIf(source, expr, flow, moving);
  if (expr.kind === ExprKind.Match) return walkMatch(source, expr, flow, moving);
  if (expr.kind === ExprKind.Call) return walkElements(source, expr.args, flow);

  return walkElements(source, expr.elements, flow);
}

/** Walks each element of an array literal in order. Each element is stored, so each one moves. */
function walkElements(source: string, elements: readonly Expr[], flow: Flow): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const element of elements) {
    const next = walkExpr(source, element, current, true);
    if (!next.ok) return next;

    current = next.value;
  }

  return ok(current);
}

/** Walks an if-expression: the condition, then both branches, whose effects join. */
function walkIf(source: string, expr: IfExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const condition = walkExpr(source, expr.condition, flow, false);
  if (!condition.ok) return condition;

  const thenFlow = walkExpr(source, expr.thenBranch, condition.value, moving);
  if (!thenFlow.ok) return thenFlow;

  const elseFlow = walkExpr(source, expr.elseBranch, condition.value, moving);
  if (!elseFlow.ok) return elseFlow;

  return ok(merge(condition.value, thenFlow.value, elseFlow.value));
}

/** Walks a match: the value, then each case from the same flow, whose effects join. */
function walkMatch(source: string, expr: MatchExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, expr.scrutinee, flow, false);
  if (!value.ok) return value;

  let joined: Flow | undefined;
  for (const arm of expr.arms) {
    const armFlow = walkExpr(source, arm.value, value.value, moving);
    if (!armFlow.ok) return armFlow;

    joined = joined === undefined ? armFlow.value : merge(value.value, joined, armFlow.value);
  }

  return ok(joined ?? value.value);
}

/** Walks a name. A reference records a use. An owner records an access, and a move when a whole array is moved out. */
function walkName(source: string, name: string, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const entry = flow.scope.get(name);
  if (entry === undefined) return ok(flow);

  const problem = accessProblem(source, name, entry, flow);
  if (problem !== undefined) return err(problem);
  if (entry.borrows !== undefined) return ok(withEvent(flow, { kind: EventKind.Use, id: entry.id }));

  const move = moving && isArray(entry.kind);
  const event = accessAt(flow, name, entry.id, move, move);
  const next = withEvent(flow, event);
  if (!move) return ok(next);

  return ok(withMoved(next, entry.id, new Set([""])));
}

/** Walks an index chain. Moving an array element out of its name moves that element's path. */
function walkIndex(source: string, expr: IndexExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const chain = chainOf(expr);
  const indexed = walkIndexes(source, chain.indexes, flow);
  if (!indexed.ok) return indexed;

  if (chain.root.kind !== ExprKind.Identifier) return walkExpr(source, chain.root, indexed.value, false);

  const current = indexed.value;
  const name = chain.root.name;
  const entry = current.scope.get(name);
  if (entry === undefined) return ok(current);

  const problem = accessProblem(source, name, entry, current);
  if (problem !== undefined) return err(problem);
  if (entry.borrows !== undefined) return ok(withEvent(current, { kind: EventKind.Use, id: entry.id }));

  const move = moving && isArray(kindOf(source, expr, kindsOf(current)));
  const next = withEvent(current, accessAt(current, name, entry.id, move, move));
  if (!move) return ok(next);

  const path = literalPath(chain.indexes) ?? "";
  return ok(withMoved(next, entry.id, new Set([...(current.moved.get(entry.id) ?? []), path])));
}

/** Walks the index expressions of a target, which are read and not moved. */
function walkIndexes(source: string, indexes: readonly Expr[], flow: Flow): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const index of indexes) {
    const next = walkExpr(source, index, current, false);
    if (!next.ok) return next;

    current = next.value;
  }

  return ok(current);
}

/** Walks statements in order. Each let adds its name for the statements after it. */
function walkStatements(source: string, statements: readonly Statement[], flow: Flow): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const stmt of statements) {
    const next = walkStatement(source, stmt, current);
    if (!next.ok) return next;

    current = next.value;
  }

  return ok(current);
}

/** Walks one statement and returns the flow the statements after it see. */
function walkStatement(source: string, stmt: Statement, flow: Flow): Result<Flow, InterpretTuffError> {
  if (stmt.kind === StatementKind.Expression) return walkExpr(source, stmt.value, flow, false);
  if (stmt.kind === StatementKind.Fn) {
    const entry: Entry = { id: flow.next, kind: undefined, borrows: undefined, writable: false, signature: signatureOf(stmt) };
    return ok({ ...flow, scope: new Map(flow.scope).set(signatureKey(stmt.name), entry), next: flow.next + 1 });
  }
  if (stmt.kind === StatementKind.Let) {
    const value = walkExpr(source, stmt.value, flow, true);
    if (!value.ok) return value;

    const kind = kindOf(source, stmt.value, kindsOf(flow));
    const entry: Entry = { id: value.value.next, kind, borrows: undefined, writable: false };
    return ok({ ...value.value, scope: new Map(value.value.scope).set(stmt.name, entry), next: value.value.next + 1 });
  }
  if (stmt.kind === StatementKind.LetRef) return walkLetRef(source, stmt, flow);
  if (stmt.kind === StatementKind.Assign) return walkAssign(source, stmt, flow);
  if (stmt.kind === StatementKind.AssignElement) return walkAssignElement(source, stmt, flow);
  if (stmt.kind === StatementKind.AssignDeref) return walkAssignDeref(source, stmt, flow);
  if (stmt.kind === StatementKind.Block) {
    const inner = walkStatements(source, stmt.statements, flow);
    if (!inner.ok) return inner;

    return ok(leave(flow, inner.value));
  }
  if (stmt.kind === StatementKind.If) return walkIfStatement(source, stmt, flow);

  return walkWhile(source, stmt, flow);
}

/** Walks let NAME = &[mut] TARGET[index]... . The new name borrows the array that the target belongs to. */
function walkLetRef(source: string, stmt: LetRefStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const target = flow.scope.get(stmt.target);
  if (target === undefined) return ok(flow);

  const problem = accessProblem(source, stmt.target, target, flow);
  if (problem !== undefined) return err(problem);

  const indexed = walkIndexes(source, stmt.indexes, flow);
  if (!indexed.ok) return indexed;

  const current = indexed.value;
  const seen = target.borrows !== undefined
    ? withEvent(current, { kind: EventKind.Use, id: target.id })
    : withEvent(current, accessAt(current, stmt.target, target.id, false, false));
  const entry: Entry = {
    id: seen.next,
    kind: undefined,
    borrows: target.borrows ?? target.id,
    writable: stmt.writable,
  };
  return ok({ ...seen, scope: new Map(seen.scope).set(stmt.name, entry), next: seen.next + 1 });
}

/** Walks NAME = value. The value moves, and a whole new value makes NAME usable again. */
function walkAssign(source: string, stmt: AssignStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  if (!value.ok) return value;

  const entry = value.value.scope.get(stmt.name);
  if (entry === undefined || entry.borrows !== undefined) return ok(value.value);

  const written = withEvent(value.value, accessAt(value.value, stmt.name, entry.id, true, false));
  return ok(withMoved(written, entry.id, new Set<string>()));
}

/**
 * Walks NAME[index]... = value. The element's path must not lie inside a moved
 * path, and it becomes usable again when it is the moved path itself.
 */
function walkAssignElement(source: string, stmt: AssignElementStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  if (!value.ok) return value;

  const indexed = walkIndexes(source, stmt.indexes, value.value);
  if (!indexed.ok) return indexed;

  const current = indexed.value;
  const entry = current.scope.get(stmt.name);
  if (entry === undefined) return ok(current);
  if (entry.borrows !== undefined) return ok(withEvent(current, { kind: EventKind.Use, id: entry.id }));

  const written = withEvent(current, accessAt(current, stmt.name, entry.id, true, false));
  const moved = current.moved.get(entry.id) ?? new Set<string>();
  const path = literalPath(stmt.indexes);
  if (path === undefined) {
    if (moved.size > 0) return err(useAfterMove(source, stmt.name, firstPath(moved), false));

    return ok(written);
  }

  const inside = [...moved].find((q) => q !== path && (q === "" || path.startsWith(`${q}.`)));
  if (inside !== undefined) return err(useAfterMove(source, stmt.name, inside, false));

  const remaining = new Set([...moved].filter((q) => q !== path && !q.startsWith(`${path}.`)));
  return ok(withMoved(written, entry.id, remaining));
}

/** Walks *NAME = value. The value moves, and the name's array must be usable. */
function walkAssignDeref(source: string, stmt: AssignDerefStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  if (!value.ok) return value;

  const entry = value.value.scope.get(stmt.name);
  if (entry === undefined) return ok(value.value);

  const problem = accessProblem(source, stmt.name, entry, value.value);
  if (problem !== undefined) return err(problem);

  return ok(withEvent(value.value, { kind: EventKind.Use, id: entry.id }));
}

/** Walks if (condition) branch [else branch]. Either branch may run, so their effects join. */
function walkIfStatement(source: string, stmt: IfStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const condition = walkExpr(source, stmt.condition, flow, false);
  if (!condition.ok) return condition;

  const thenPart = walkStatements(source, stmt.thenBranch, condition.value);
  if (!thenPart.ok) return thenPart;

  const elsePart = walkStatements(source, stmt.elseBranch ?? [], condition.value);
  if (!elsePart.ok) return elsePart;

  return ok(merge(condition.value, leave(condition.value, thenPart.value), leave(condition.value, elsePart.value)));
}

/**
 * Walks a while loop. The body may run more than once, so it is walked a second
 * time from the flow that joins the loop's entry and the end of its first run.
 */
function walkWhile(source: string, stmt: WhileStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const condition = walkExpr(source, stmt.condition, flow, false);
  if (!condition.ok) return condition;

  const first = walkStatements(source, stmt.body, condition.value);
  if (!first.ok) return first;

  const entry = merge(condition.value, condition.value, leave(condition.value, first.value));
  const again = walkExpr(source, stmt.condition, entry, false);
  if (!again.ok) return again;

  const second = walkStatements(source, stmt.body, again.value);
  if (!second.ok) return second;

  return ok(merge(entry, entry, leave(entry, second.value)));
}

/** Checks a whole program for moves and writes that conflict with borrows used later, and for uses of moved arrays. */
export function checkMoves(source: string, expr: Expr): Result<undefined, InterpretTuffError> {
  const result = walkExpr(source, expr, START, false);
  if (!result.ok) return result;

  const conflict = borrowConflicts(source, result.value.events);
  if (conflict !== undefined) return err(conflict);

  return ok(undefined);
}
