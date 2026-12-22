import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { kindOf } from "./check.ts";
import { signatureKey, signatureOf } from "./functions.ts";
import {
  type Entry,
  type Flow,
  START,
  isAggregate,
  kindsOf,
  usable,
  withMoved,
  withEvent,
  leave,
  merge,
} from "./flow.ts";
import { kindOfType } from "./types/type-test.ts";
import {
  EventKind,
  borrowConflicts,
  type AccessEvent,
  type Borrower,
  type FlowEvent,
  type UseEvent,
} from "./borrow-conflicts.ts";
import { isStructKind, type Kind } from "./types/operate.ts";
import { accessChain, indexesOf } from "../syntax/access.ts";
import {
  ExprKind,
  StatementKind,
  type Accessor,
  type FieldExpr,
  type AssignDerefStatement,
  type AssignElementStatement,
  type AssignStatement,
  type Expr,
  type FnStatement,
  type IfExpr,
  type IfStatement,
  type IndexExpr,
  type LetRefStatement,
  type MatchExpr,
  type Statement,
  type WhileStatement,
} from "../syntax/ast.ts";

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
 * The error for a use of a moved name. path is the moved path: "" for the whole value, or
 * the path of a part such as "1" or "0.x", whose fix reassigns that part. noun says what
 * the name holds.
 */
function useAfterMove(source: string, name: string, path: string, through: boolean, noun = "array"): InterpretTuffError {
  const example = noun === "struct" ? "Name { ... }" : "[1]";
  if (through) {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} refers to ${noun === "array" ? "an" : "a"} ${noun} that was moved, so the reference cannot be used`,
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = ${example};, or stop using it after the move.`,
    );
  }
  if (path === "") {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} was moved, so its ${noun} cannot be used until it is given a new value`,
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = ${example};, or stop using it after the move.`,
    );
  }

  const indexes = path.split(".").map((part) => (/^[0-9]+$/.test(part) ? `[${part}]` : `.${part}`)).join("");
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

/** What a binding of this kind holds, for a message. */
function nounFor(kind: Kind | undefined): string {
  return kind !== undefined && isStructKind(kind) ? "struct" : "array";
}

/** The error when a name cannot be used because its value was moved, or a reference's value was. */
function accessProblem(source: string, name: string, entry: Entry, flow: Flow): InterpretTuffError | undefined {
  if (!usable(flow, entry.id)) return useAfterMove(source, name, firstPath(flow.moved.get(entry.id)), false, nounFor(entry.kind));
  if (entry.borrows !== undefined && !usable(flow, entry.borrows)) {
    const borrowed = [...flow.scope.values()].find((other) => other.id === entry.borrows);

    return useAfterMove(source, name, "", true, nounFor(borrowed?.kind));
  }

  return undefined;
}

/** The moved path of a chain, such as "0.x", or undefined when an index is not a literal. */
function literalPath(path: readonly Accessor[]): string | undefined {
  const parts = path.map((step) => {
    if ("field" in step) return step.field;

    return step.index.kind === ExprKind.Literal ? step.index.value.toString() : undefined;
  });

  return parts.includes(undefined) ? undefined : parts.join(".");
}

/** Walks an expression. When moving, a whole array used as the value is moved out of its name. */
function walkExpr(source: string, expr: Expr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  if (expr.kind === ExprKind.Literal || expr.kind === ExprKind.Boolean) return ok(flow);
  if (expr.kind === ExprKind.Identifier) return walkName(source, expr.name, flow, moving);
  if (expr.kind === ExprKind.Deref) return walkName(source, expr.name, flow, false);
  if (expr.kind === ExprKind.Index || expr.kind === ExprKind.Field) return walkAccess(source, expr, flow, moving);
  if (expr.kind === ExprKind.Struct) return walkElements(source, expr.fields.map((field) => field.value), flow);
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

  const move = moving && isAggregate(entry.kind);
  const event = accessAt(flow, name, entry.id, move, move);
  const next = withEvent(flow, event);
  if (!move) return ok(next);

  return ok(withMoved(next, entry.id, new Set([""])));
}

/** Walks a chain of [index] and .field. Moving an array or struct out of a part of its name moves that part's path. */
function walkAccess(source: string, expr: IndexExpr | FieldExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const chain = accessChain(expr);
  const indexed = walkIndexes(source, indexesOf(chain.path), flow);
  if (!indexed.ok) return indexed;

  if (chain.root.kind !== ExprKind.Identifier) return walkExpr(source, chain.root, indexed.value, false);

  const current = indexed.value;
  const name = chain.root.name;
  const entry = current.scope.get(name);
  if (entry === undefined) return ok(current);

  const problem = accessProblem(source, name, entry, current);
  if (problem !== undefined) return err(problem);
  if (entry.borrows !== undefined) return ok(withEvent(current, { kind: EventKind.Use, id: entry.id }));

  const move = moving && isAggregate(kindOf(source, expr, kindsOf(current)));
  const next = withEvent(current, accessAt(current, name, entry.id, move, move));
  if (!move) return ok(next);

  const path = literalPath(chain.path) ?? "";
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
  if (stmt.kind === StatementKind.Fn) return walkFn(source, stmt, flow);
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

/**
 * Walks a function's body once, with its parameters as new bindings, and records its
 * signature. The body runs only when called, so what it moves or borrows stays inside it.
 */
function walkFn(source: string, stmt: FnStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  let inside = flow;
  for (const param of stmt.params) {
    const entry: Entry = { id: inside.next, kind: kindOfType(param.type), borrows: undefined, writable: false };
    inside = { ...inside, scope: new Map(inside.scope).set(param.name, entry), next: inside.next + 1 };
  }

  const body = walkExpr(source, stmt.body, inside, true);
  if (!body.ok) return body;

  const conflict = borrowConflicts(source, body.value.events.slice(flow.events.length));
  if (conflict !== undefined) return err(conflict);

  const id = body.value.next;
  const entry: Entry = { id, kind: undefined, borrows: undefined, writable: false, signature: signatureOf(stmt) };
  return ok({ ...flow, scope: new Map(flow.scope).set(signatureKey(stmt.name), entry), next: id + 1 });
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
 * Walks NAME[index].field... = value. The part's path must not lie inside a moved
 * path, and it becomes usable again when it is the moved path itself.
 */
function walkAssignElement(source: string, stmt: AssignElementStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  if (!value.ok) return value;

  const indexed = walkIndexes(source, indexesOf(stmt.path), value.value);
  if (!indexed.ok) return indexed;

  const current = indexed.value;
  const entry = current.scope.get(stmt.name);
  if (entry === undefined) return ok(current);
  if (entry.borrows !== undefined) return ok(withEvent(current, { kind: EventKind.Use, id: entry.id }));

  const written = withEvent(current, accessAt(current, stmt.name, entry.id, true, false));
  const moved = current.moved.get(entry.id) ?? new Set<string>();
  const path = literalPath(stmt.path);
  if (path === undefined) {
    if (moved.size > 0) return err(useAfterMove(source, stmt.name, firstPath(moved), false, nounFor(entry.kind)));

    return ok(written);
  }

  const inside = [...moved].find((q) => q !== path && (q === "" || path.startsWith(`${q}.`)));
  if (inside !== undefined) return err(useAfterMove(source, stmt.name, inside, false, nounFor(entry.kind)));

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
