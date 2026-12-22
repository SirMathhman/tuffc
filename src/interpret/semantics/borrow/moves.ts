import { FILES, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import type { LetPatternStatement, MatchArm } from "../../syntax/ast.ts";
import { borrowedSubject, boundNames } from "../matching/patterns.ts";
import { armKind } from "../matching/match.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { kindOf } from "../checking/check.ts";
import {
  type Flow,
  START,
  accessAt,
  declare,
  escapeFrom,
  movesOnRead,
  kindsOf,
  withOutEntry,
  exportEntries,
  loansOf,
  withMoved,
  withEvent,
  rebound,
  withResult,
  stored,
  storedIn,
  leave,
  merge,
} from "./flow.ts";
import { kindOfType } from "../types/type-test.ts";
import { operatorExpansion } from "../struct-equality.ts";
import { loansOfKind, NO_LOANS, unionLoans, type Loans } from "./loans.ts";
import { EventKind, borrowConflicts, outlives } from "./borrow-conflicts.ts";
import { movedReads } from "../drop/move-reads.ts";
import { pendingDrop, replayDrops, type PendingDrop } from "./drop-points.ts";
import {
  accessProblem,
  firstPath,
  nounFor,
  useAfterMove,
  walkCall,
  walkElements,
  walkFnName,
  walkLambda,
  walkFn,
  walkOutFn,
  walkIndexes,
  walkRef,
} from "./walk-borrows.ts";
import { isRefKind, type Kind } from "../types/kinds.ts";
import { walkFor, walkWhile, type LoopWalk } from "./walk-loops.ts";
import { joinPaths, walkYield } from "./walk-yield.ts";
import { accessChain, indexesOf } from "../../syntax/access.ts";
import {
  ExprKind,
  StatementKind,
  type Accessor,
  type FieldExpr,
  type AssignDerefStatement,
  type AssignElementStatement,
  type AssignStatement,
  type Expr,
  type IfExpr,
  type IfStatement,
  type IndexExpr,
  type MatchExpr,
  type Statement,
} from "../../syntax/ast.ts";

/** The moved path of a chain, such as "0.x", or undefined when an index is not a literal. */
function literalPath(path: readonly Accessor[]): string | undefined {
  const parts = path.map((step) => {
    if ("field" in step) return step.field;

    return step.index.kind === ExprKind.Literal ? step.index.value.toString() : undefined;
  });

  return parts.includes(undefined) ? undefined : parts.join(".");
}

/** The flow with a value that borrows nothing, such as a number. */
function plain(flow: Result<Flow, InterpretTuffError>): Result<Flow, InterpretTuffError> {
  return flow.ok ? ok(withResult(flow.value, NO_LOANS)) : flow;
}

/** Ends the scope that began at outer. No reference to a name declared inside it may remain. */
function close(source: string, outer: Flow, inner: Flow): Result<Flow, InterpretTuffError> {
  const escape = escapeFrom(inner, outer.next);
  if (escape !== undefined) return err(outlives(source, escape.holder, escape.owner));

  return ok(leave(outer, inner));
}

/**
 * Walks an expression, leaving in the flow's result what its value borrows. When moving, a
 * whole array used as the value is moved out of its name.
 */
function walkExpr(source: string, expr: Expr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  if (expr.kind === ExprKind.Literal || expr.kind === ExprKind.Boolean || expr.kind === ExprKind.Void) return ok(withResult(flow, NO_LOANS));
  if (expr.kind === ExprKind.ThisScope) return walkThis(source, flow, expr.out === true);
  if (expr.kind === ExprKind.Identifier) {
    if (moving && movesOnRead(flow.scope.get(expr.name)?.kind)) movedReads.add(expr);

    return walkName(source, expr.name, flow, moving);
  }
  if (expr.kind === ExprKind.Ref) return walkRef(source, expr, flow, walkExpr);
  if (expr.kind === ExprKind.Deref) {
    const operand = walkExpr(source, expr.operand, flow, false);
    if (!operand.ok) return operand;

    return ok(withResult(operand.value, loansOfKind(kindOf(source, expr, kindsOf(operand.value)), operand.value.result)));
  }
  if (expr.kind === ExprKind.Index || expr.kind === ExprKind.Field) return walkAccess(source, expr, flow, moving);
  if (expr.kind === ExprKind.Struct) return walkElements(source, expr.fields.map((field) => field.value), flow, walkExpr);
  if (expr.kind === ExprKind.Not) return plain(walkExpr(source, expr.operand, flow, false));
  if (expr.kind === ExprKind.Is || expr.kind === ExprKind.IsPattern) return plain(walkExpr(source, expr.operand, flow, false));
  if (expr.kind === ExprKind.Binary) {
    // Both operands are read even when the expression stands for one that reads neither, such as an empty struct's ==.
    const left = walkExpr(source, expr.left, flow, false);
    if (!left.ok) return left;

    const right = walkExpr(source, expr.right, left.value, false);
    if (!right.ok) return right;

    const expansion = operatorExpansion(expr);
    return plain(expansion === undefined ? right : walkExpr(source, expansion, right.value, false));
  }
  if (expr.kind === ExprKind.Block) {
    const inner = walkStatements(source, expr.statements, flow, expr.result);
    if (!inner.ok) return inner;

    const result = inner.value.unreachable === true ? ok(withResult(inner.value, NO_LOANS)) : walkExpr(source, expr.result, inner.value, moving);
    if (!result.ok) return result;

    return endBlock(source, flow, result.value);
  }
  if (expr.kind === ExprKind.If) return walkIf(source, expr, flow, moving);
  if (expr.kind === ExprKind.Match) return walkMatch(source, expr, flow, moving);
  if (expr.kind === ExprKind.Call) return walkCall(source, expr, flow, walkExpr);
  // A closure reads the names it sees by reference, and its body is checked where it is written, so it moves nothing here.
  if (expr.kind === ExprKind.Lambda) return walkLambda(source, expr, flow);

  return walkElements(source, expr.elements, flow, walkExpr);
}

/**
 * Ends a block. A yield that left it gives its value, so the loans of the yields are part of the block's value, which no name
 * declared in the block may outlive. Its statements have ended, so its flow is reachable again after it.
 */
function endBlock(source: string, outer: Flow, inner: Flow): Result<Flow, InterpretTuffError> {
  const value = withResult(inner, unionLoans([inner.result, inner.exits ?? NO_LOANS]));
  const closed = close(source, outer, value);
  if (!closed.ok) return closed;

  return ok({ ...closed.value, exits: NO_LOANS, unreachable: false });
}

/** The flow where paths split, for a path after an earlier one: its new bindings take ids of their own. */
function sibling(split: Flow, earlier: Flow | undefined): Flow {
  return earlier === undefined ? split : { ...split, next: earlier.next };
}

/** Walks an if-expression: the condition, then both branches, whose effects join. */
function walkIf(source: string, expr: IfExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const condition = walkExpr(source, expr.condition, flow, false);
  if (!condition.ok) return condition;

  const thenFlow = walkExpr(source, expr.thenBranch, condition.value, moving);
  if (!thenFlow.ok) return thenFlow;

  const elseFlow = walkExpr(source, expr.elseBranch, sibling(condition.value, thenFlow.value), moving);
  if (!elseFlow.ok) return elseFlow;

  return ok(merge(condition.value, thenFlow.value, elseFlow.value));
}

/**
 * Walks a match: the value is moved as a let's value is, then each case from the same flow, whose
 * effects join. A shape case declares the names it binds for its own value.
 */
function walkMatch(source: string, expr: MatchExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const moves = expr.arms.some((arm) => arm.shape !== undefined && arm.shape.borrowed !== true);
  const value = walkExpr(source, expr.scrutinee, flow, moves);
  if (!value.ok) return value;

  const scrutinee = kindOf(source, expr.scrutinee, kindsOf(flow));
  let joined: Flow | undefined;
  for (const arm of expr.arms) {
    const armFlow = walkArm(source, arm, expr.scrutinee, scrutinee, value.value, sibling(value.value, joined), moving);
    if (!armFlow.ok) return armFlow;

    joined = joined === undefined ? armFlow.value : merge(value.value, joined, armFlow.value);
  }

  return ok(joined ?? value.value);
}

/**
 * Walks one case's value. A shape case first declares the names it binds, with the loans of the
 * matched value, and the names leave the flow after the value.
 */
function walkArm(
  source: string,
  arm: MatchArm,
  subjectExpr: Expr,
  scrutinee: Kind | undefined,
  subject: Flow,
  base: Flow,
  moving: boolean,
): Result<Flow, InterpretTuffError> {
  if (arm.shape === undefined) return walkExpr(source, arm.value, base, moving);

  const bound = boundNames(FILES.check, source, arm.shape, armKind(arm, scrutinee), false);
  if (!bound.ok) return bound;

  const held = arm.shape.borrowed === true ? walkBorrowed(source, subjectExpr, base) : ok(withResult(base, subject.result));
  if (!held.ok) return held;

  const declared = bound.value.reduce(
    (next, name) => declare(next, name.name, name.kind, loansOfKind(name.kind, held.value.result)),
    held.value,
  );
  const value = walkExpr(source, arm.value, declared, moving);
  if (!value.ok) return value;

  return close(source, base, value.value);
}

/** Walks the subject of a borrowing pattern: a name is borrowed, so its loans are kept and nothing is moved. */
function walkBorrowed(source: string, subject: Expr, flow: Flow): Result<Flow, InterpretTuffError> {
  if (subject.kind !== ExprKind.Identifier) return walkExpr(source, subject, flow, false);

  return walkRef(source, borrowedSubject(subject.name), flow, walkExpr);
}

/** Walks a name: it records a use of what the name borrows and an access to the name, and a move when a whole array is moved out. */
function walkName(source: string, name: string, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const entry = flow.scope.get(name);
  if (entry === undefined) return walkFnName(source, name, flow);

  const problem = accessProblem(source, name, entry, flow);
  if (problem !== undefined) return err(problem);

  const move = moving && movesOnRead(entry.kind);
  const used = withEvent(flow, { kind: EventKind.Use, id: entry.id });
  const next = withEvent(used, accessAt(used, name, entry.id, move, move));
  const read = withResult(next, loansOfKind(entry.kind, loansOf(next, entry.id)));
  if (!move) return ok(read);

  return ok(withMoved(read, entry.id, new Set([""])));
}

/**
 * Walks a bare this. It reads each name of the nearest fn, or of the root outside any fn, and moves each
 * aggregate among them, as a use of the whole struct does. Scalars are copied and stay usable.
 */
function walkThis(source: string, flow: Flow, outOnly: boolean): Result<Flow, InterpretTuffError> {
  const start = flow.fnStart ?? 0;
  const names = [...flow.scope]
    .filter(([, entry]) => entry.signature === undefined && entry.id >= start && (!outOnly || entry.out === true))
    .map(([name]) => name)
    .sort();
  let current = flow;
  const loans: Loans[] = [];
  for (const name of names) {
    const step = walkName(source, name, current, true);
    if (!step.ok) return step;

    loans.push(step.value.result);
    current = step.value;
  }

  return ok(withResult(current, unionLoans(loans)));
}

/** Whether a chain of [index] and .field passes through a reference, so what it reads is not part of its name. */
function passesRef(source: string, expr: IndexExpr | FieldExpr, flow: Flow): boolean {
  const target = expr.target;
  const kind = kindOf(source, target, kindsOf(flow));
  if (kind !== undefined && isRefKind(kind)) return true;

  return (target.kind === ExprKind.Index || target.kind === ExprKind.Field) && passesRef(source, target, flow);
}

/** Walks a chain of [index] and .field. Moving an array or struct out of a part of its name moves that part's path. */
function walkAccess(source: string, expr: IndexExpr | FieldExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const chain = accessChain(expr);
  const indexed = walkIndexes(source, indexesOf(chain.path), flow, walkExpr);
  if (!indexed.ok) return indexed;

  if (chain.root.kind !== ExprKind.Identifier) {
    const root = walkExpr(source, chain.root, indexed.value, false);
    if (!root.ok) return root;

    return ok(withResult(root.value, loansOfKind(kindOf(source, expr, kindsOf(root.value)), root.value.result)));
  }

  const current = indexed.value;
  const name = chain.root.name;
  const entry = current.scope.get(name);
  if (entry === undefined) return ok(withResult(current, NO_LOANS));

  const problem = accessProblem(source, name, entry, current);
  if (problem !== undefined) return err(problem);

  const kind = kindOf(source, expr, kindsOf(current));
  const move = moving && movesOnRead(kind) && !passesRef(source, expr, current);
  const used = withEvent(current, { kind: EventKind.Use, id: entry.id });
  const next = withEvent(used, accessAt(used, name, entry.id, move, move));
  const read = withResult(next, loansOfKind(kind, loansOf(next, entry.id)));
  if (!move) return ok(read);

  const path = literalPath(chain.path) ?? "";
  return ok(withMoved(read, entry.id, new Set([...(current.moved.get(entry.id) ?? []), path])));
}

/** The result of a block that ends in no value. */
const VOID_RESULT: Expr = { kind: ExprKind.Void };

/**
 * Walks statements in order. Each let adds its name for the statements after it, and a let of a struct with a drop makes
 * that drop due after its last use, which is replayed at that point. result is the value of the block, which is read last.
 */
function walkStatements(source: string, statements: readonly Statement[], flow: Flow, result: Expr = VOID_RESULT): Result<Flow, InterpretTuffError> {
  let current = flow;
  const pending: PendingDrop[] = [];
  for (const [index, stmt] of statements.entries()) {
    const next = walkStatement(source, stmt, current);
    if (!next.ok) return next;

    current = next.value;
    // A yield on every path leaves the block, so the statements after it are not on this path.
    if (current.unreachable === true) return ok(current);

    const drop = stmt.kind === StatementKind.Let ? pendingDrop(current, stmt, statements, index, result) : undefined;
    if (drop !== undefined) pending.push(drop);

    const replayed = replayDrops(source, pending, index, current);
    if (!replayed.ok) return replayed;

    current = replayed.value;
  }

  return replayDrops(source, pending, statements.length, current);
}

/** Walks one statement and returns the flow the statements after it see. */
function walkStatement(source: string, stmt: Statement, flow: Flow): Result<Flow, InterpretTuffError> {
  if (stmt.kind === StatementKind.Expression) return walkExpr(source, stmt.value, flow, false);
  // A yielded value leaves its block, as the result of a block does.
  if (stmt.kind === StatementKind.Yield) return walkYield(source, stmt, flow, walkExpr);
  if (stmt.kind === StatementKind.Fn) return walkFn(source, stmt, flow, walkExpr);
  if (stmt.kind === StatementKind.OutFn) return walkOutFn(source, stmt, flow, walkExpr);
  if (stmt.kind === StatementKind.Namespace) {
    const inner = walkStatements(source, stmt.statements, flow);
    if (!inner.ok) return inner;

    return ok(exportEntries(stmt, flow, inner.value));
  }
  if (stmt.kind === StatementKind.Let) {
    const value = walkExpr(source, stmt.value, flow, true);
    if (!value.ok) return value;

    const kind = stmt.annotation === undefined ? kindOf(source, stmt.value, kindsOf(flow)) : kindOfType(stmt.annotation);
    const declared = declare(value.value, stmt.name, kind, loansOfKind(kind, value.value.result));
    return ok(stmt.out === true ? withOutEntry(declared, stmt.name, stmt.mutable) : declared);
  }
  if (stmt.kind === StatementKind.LetPattern) return walkLetPattern(source, stmt, flow);
  if (stmt.kind === StatementKind.Assign) return walkAssign(source, stmt, flow);
  if (stmt.kind === StatementKind.AssignElement) return walkAssignElement(source, stmt, flow);
  if (stmt.kind === StatementKind.AssignDeref) return walkAssignDeref(source, stmt, flow);
  if (stmt.kind === StatementKind.Block) {
    const inner = walkStatements(source, stmt.statements, flow);
    if (!inner.ok) return inner;

    return close(source, flow, withResult(inner.value, NO_LOANS));
  }
  if (stmt.kind === StatementKind.If) return walkIfStatement(source, stmt, flow);
  if (stmt.kind === StatementKind.For) return walkFor(source, stmt, flow, LOOP_WALK);

  return walkWhile(source, stmt, flow, LOOP_WALK);
}

/** The walks that loops use. */
const LOOP_WALK: LoopWalk = {
  expr: walkExpr,
  statements: walkStatements,
  close,
  kindOf: (source, expr, flow) => kindOf(source, expr, kindsOf(flow)),
};

/** Walks NAME = value. The value moves, and a whole new value makes NAME usable again. */
function walkAssign(source: string, stmt: AssignStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  if (!value.ok) return value;

  const entry = value.value.scope.get(stmt.name);
  if (entry === undefined) return ok(value.value);

  const loans = loansOfKind(entry.kind, value.value.result);
  const written = withEvent(value.value, accessAt(value.value, stmt.name, entry.id, true, false));
  return ok(withMoved(rebound(written, entry.id, stmt.name, loans), entry.id, new Set<string>()));
}

/**
 * Walks NAME[index].field... = value. The part's path must not lie inside a moved
 * path, and it becomes usable again when it is the moved path itself.
 */
function walkAssignElement(source: string, stmt: AssignElementStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  if (!value.ok) return value;

  const indexed = walkIndexes(source, indexesOf(stmt.path), value.value, walkExpr);
  if (!indexed.ok) return indexed;

  const entry = indexed.value.scope.get(stmt.name);
  if (entry === undefined) return ok(indexed.value);

  const current = stored(indexed.value, entry.id, value.value.result);
  if (entry.kind !== undefined && isRefKind(entry.kind)) return ok(withEvent(current, { kind: EventKind.Use, id: entry.id }));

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

/** Walks *TARGET = value. The value moves, and whatever TARGET borrows with &mut may now hold what it borrows. */
function walkAssignDeref(source: string, stmt: AssignDerefStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  if (!value.ok) return value;

  const target = walkExpr(source, stmt.target, value.value, false);
  if (!target.ok) return target;

  const owners = [...target.value.result].filter(([, writable]) => writable).map(([owner]) => owner);
  return ok(storedIn(target.value, owners, value.value.result));
}

/** Walks if (condition) branch [else branch]. Either branch may run, so their effects join. */
function walkIfStatement(source: string, stmt: IfStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const condition = walkExpr(source, stmt.condition, flow, false);
  if (!condition.ok) return condition;

  const thenPart = walkStatements(source, stmt.thenBranch, condition.value);
  if (!thenPart.ok) return thenPart;

  const elsePart = walkStatements(source, stmt.elseBranch ?? [], sibling(condition.value, thenPart.value));
  if (!elsePart.ok) return elsePart;

  const thenClosed = close(source, condition.value, withResult(thenPart.value, NO_LOANS));
  if (!thenClosed.ok) return thenClosed;

  const elseClosed = close(source, condition.value, withResult(elsePart.value, NO_LOANS));
  if (!elseClosed.ok) return elseClosed;

  return ok(joinPaths(condition.value, thenClosed.value, elseClosed.value));
}

/** The program itself: its names live as long as its value, so the top level is not closed. */
function walkProgram(source: string, expr: Expr): Result<Flow, InterpretTuffError> {
  if (expr.kind !== ExprKind.Block) return walkExpr(source, expr, START, false);

  const statements = walkStatements(source, expr.statements, START, expr.result);
  return statements.ok ? walkExpr(source, expr.result, statements.value, false) : statements;
}

/** Checks a whole program for moves and writes that conflict with borrows used later, for uses of moved arrays, and for references that outlive what they borrow. */
export function checkMoves(source: string, expr: Expr): Result<undefined, InterpretTuffError> {
  const result = walkProgram(source, expr);
  if (!result.ok) return result;

  const conflict = borrowConflicts(source, result.value.events);
  if (conflict !== undefined) return err(conflict);

  return ok(undefined);
}

/** A let of a pattern moves its value whole, except a pattern test's let, which only reads it. Then it binds each name. */
function walkLetPattern(source: string, stmt: LetPatternStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = stmt.pattern.borrowed === true ? walkBorrowed(source, stmt.value, flow) : walkExpr(source, stmt.value, flow, stmt.test !== true);
  if (!value.ok) return value;

  const bound = boundNames(FILES.check, source, stmt.pattern, kindOf(source, stmt.value, kindsOf(flow)), stmt.lenient === true);
  if (!bound.ok) return bound;

  return ok(bound.value.reduce((next, name) => declare(next, name.name, name.kind, loansOfKind(name.kind, value.value.result)), value.value));
}
