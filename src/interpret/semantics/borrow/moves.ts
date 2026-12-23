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
  asViews,
  withMoved,
  withEvent,
  rebound,
  withResult,
  stored,
  storedIn,
  leave,
  merge,
  usable,
} from "./flow.ts";
import { kindOfType } from "../types/type-test.ts";
import { operatorExpansion } from "../struct-equality.ts";
import { loansOfKind, NO_LOANS, unionLoans, type Loans } from "./loans.ts";
import { EventKind, borrowConflicts, outlives, useAfterMove } from "./borrow-conflicts.ts";
import { movedReads } from "../types/move-reads.ts";
import { copyValues, receiverMoved, endValues, ownFamilies, partFamilies, partKind, reachableFamilies, restFamilies, SOME_ELEMENT, takeParts, WHOLE } from "./drops/drop-effects.ts";
import { pendingDrop, replayDrops, replayParamDrops, replayOnExits, type PendingDrop } from "./drops/drop-points.ts";
import {
  accessProblem,
  firstPath,
  nounFor,
  walkCall,
  walkElements,
  walkFnName,
  walkLambda,
  walkFn,
  walkIndexes,
  walkRef,
} from "./walk-borrows.ts";
import { walkOutFn } from "./methods/walk-method.ts";
import { isRefKind, type Kind } from "../types/kinds.ts";
import { walkFor, walkWhile, type LoopWalk } from "./walk-loops.ts";
import { walkYield } from "./walk-yield.ts";
import { endBlock, walkBorrowed, walkIf, walkIfStatement, walkMatch } from "./walk-branches.ts";
import { declaredNames, lastUse } from "../drop/last-use.ts";
import { accessChain, indexesOf, isFresh, isPlace } from "../../syntax/access.ts";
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
  if (expr.kind === ExprKind.Literal || expr.kind === ExprKind.Boolean || expr.kind === ExprKind.Void || expr.kind === ExprKind.Host) return ok(withResult(flow, NO_LOANS));
  if (expr.kind === ExprKind.ThisScope) return walkThis(source, flow, expr.out === true);
  if (expr.kind === ExprKind.Identifier) {
    if (moving && movesOnRead(flow.scope.get(expr.name)?.kind)) movedReads.add(expr);

    return walkName(source, expr.name, flow, moving);
  }
  if (expr.kind === ExprKind.Ref) return walkRef(source, expr, flow, walkExpr);
  // A contract object holds its reference, so it borrows what the reference does.
  if (expr.kind === ExprKind.ContractObject) return walkExpr(source, expr.value, flow, moving);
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

    return endBlock(NESTED_WALK, source, flow, result.value);
  }
  if (expr.kind === ExprKind.If) return walkIf(NESTED_WALK, source, expr, flow, moving);
  if (expr.kind === ExprKind.Match) return walkMatch(NESTED_WALK, source, expr, flow, moving);
  if (expr.kind === ExprKind.Call) return walkCall(source, expr, flow, walkExpr);
  // A closure reads the names it sees by reference, and its body is checked where it is written, so it moves nothing here.
  if (expr.kind === ExprKind.Lambda) return walkLambda(source, expr, flow, walkExpr);

  return walkElements(source, expr.elements, flow, walkExpr);
}

/** Walks a name: it records a use of what the name borrows and an access to the name, and a move when a whole array is moved out. */
function walkName(source: string, name: string, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const entry = flow.scope.get(name);
  if (entry === undefined) return walkFnName(source, name, flow);

  const problem = accessProblem(source, name, entry, flow);
  if (problem !== undefined) return err(problem);

  const move = moving && movesOnRead(entry.kind);
  if (move && entry.ending === true) return err(receiverMoved(source, name));
  if (move && entry.view === true) {
    const copied = copyValues(source, flow, reachableFamilies(entry.kind));
    if (!copied.ok) return copied;
  }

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
    const walked = walkExpr(source, chain.root, indexed.value, false);
    if (!walked.ok) return walked;

    // A part taken from a value that was just made has no other owner. From any other expression, something may still hold it.
    const fresh = isFresh(chain.root);
    const part = kindOf(source, expr, kindsOf(walked.value));
    const taken = moving && movesOnRead(part);
    const move = taken && fresh && !passesRef(source, expr, walked.value);
    const rootKind = kindOf(source, chain.root, kindsOf(walked.value));
    const root = taken && !move ? copyValues(source, walked.value, reachableFamilies(part)) : move ? takeParts(source, walked.value, partFamilies(rootKind, chain.path)) : walked;
    if (!root.ok) return root;

    // The run marks a part that is taken as gone, and then ends the temporary it was part of.
    if (move) movedReads.add(expr);

    const ended = fresh ? endValues(source, root.value, reachableFamilies(rootKind)) : root;
    if (!ended.ok) return ended;

    return ok(withResult(ended.value, loansOfKind(kindOf(source, expr, kindsOf(ended.value)), walked.value.result)));
  }

  const current = indexed.value;
  const name = chain.root.name;
  const entry = current.scope.get(name);
  if (entry === undefined) return ok(withResult(current, NO_LOANS));

  const problem = accessProblem(source, name, entry, current);
  if (problem !== undefined) return err(problem);

  const kind = kindOf(source, expr, kindsOf(current));
  const taken = moving && movesOnRead(kind);
  const copy = taken && (entry.view === true || passesRef(source, expr, current));
  const move = taken && !passesRef(source, expr, current);
  const copied = copy ? copyValues(source, current, reachableFamilies(kind)) : ok(current);
  if (!copied.ok) return copied;

  const owned = move ? takeParts(source, copied.value, partFamilies(entry.kind, chain.path)) : copied;
  if (!owned.ok) return owned;

  const used = withEvent(owned.value, { kind: EventKind.Use, id: entry.id });
  const next = withEvent(used, accessAt(used, name, entry.id, move, move));
  const read = withResult(next, loansOfKind(kind, loansOf(next, entry.id)));
  if (!move) return ok(read);

  // The run marks the part as gone, so the value it was part of does not drop it.
  movedReads.add(expr);
  const path = literalPath(chain.path);
  const paths = path === undefined ? [WHOLE, SOME_ELEMENT] : [path];
  return ok(withMoved(read, entry.id, new Set([...(current.moved.get(entry.id) ?? []), ...paths])));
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

    const left = replayOnExits(source, pending, index, current, next.value);
    if (!left.ok) return left;

    current = left.value;
    // A yield on every path leaves the block, so the statements after it are not on this path.
    if (current.unreachable === true) return ok(current);

    for (const name of declaredNames(stmt)) {
      const drop = pendingDrop(current, name, lastUse(name, statements, index, result));
      if (drop !== undefined) pending.push(drop);
    }

    const replayed = replayDrops(source, pending, index, current);
    if (!replayed.ok) return replayed;

    current = replayed.value;
  }

  return replayDrops(source, pending, statements.length, current);
}

/** Walks an expression whose value is not used. A value that no place holds is taken by the statement, and ends with it. */
function walkDiscarded(source: string, expr: Expr, flow: Flow): Result<Flow, InterpretTuffError> {
  if (isPlace(expr)) return walkExpr(source, expr, flow, false);

  const value = walkExpr(source, expr, flow, true);
  if (!value.ok) return value;

  return endValues(source, value.value, reachableFamilies(kindOf(source, expr, kindsOf(value.value))));
}

/** Walks one statement and returns the flow the statements after it see. */
function walkStatement(source: string, stmt: Statement, flow: Flow): Result<Flow, InterpretTuffError> {
  if (stmt.kind === StatementKind.Expression) return walkDiscarded(source, stmt.value, flow);
  // A yielded value leaves its block, as the result of a block does.
  if (stmt.kind === StatementKind.Yield || stmt.kind === StatementKind.Return) return walkYield(source, stmt, flow, walkExpr);
  if (stmt.kind === StatementKind.Fn) return walkFn(source, stmt, flow, walkExpr, replayParamDrops);
  if (stmt.kind === StatementKind.OutFn) return walkOutFn(source, stmt, flow, walkExpr);
  if (stmt.kind === StatementKind.Satisfies) return ok(flow);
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
    return ok(stmt.out === true || stmt.captured === true ? withOutEntry(declared, stmt.name, stmt.mutable) : declared);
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
  if (stmt.kind === StatementKind.If) return walkIfStatement(NESTED_WALK, source, stmt, flow);
  if (stmt.kind === StatementKind.For) return walkFor(source, stmt, flow, NESTED_WALK);

  return walkWhile(source, stmt, flow, NESTED_WALK);
}

/** The walks that loops use. */
const NESTED_WALK: LoopWalk = {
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
  // The value that the name held is dropped as the new one takes its place.
  const whole = value.value.surely?.has(entry.id) === true;
  const ended = whole ? ok(value.value) : endValues(source, value.value, reachableFamilies(entry.kind));
  if (!ended.ok) return ended;

  const written = withEvent(ended.value, accessAt(ended.value, stmt.name, entry.id, true, false));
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

  const held = literalPath(stmt.path);
  const replaced = held !== undefined && indexed.value.moved.get(entry.id)?.has(held) === true ? [] : reachableFamilies(partKind(entry.kind, stmt.path));
  const dropped = endValues(source, indexed.value, replaced);
  if (!dropped.ok) return dropped;

  const current = stored(dropped.value, entry.id, value.value.result);
  if (entry.kind !== undefined && isRefKind(entry.kind)) return ok(withWritesTo(withEvent(current, { kind: EventKind.Use, id: entry.id }), entry.id));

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
  const through = kindOf(source, stmt.target, kindsOf(target.value));
  const replaced = through !== undefined && isRefKind(through) ? reachableFamilies(through.referent) : [];
  const dropped = endValues(source, target.value, replaced);
  if (!dropped.ok) return dropped;

  return ok(storedIn(dropped.value, owners, value.value.result));
}

/**
 * The flow with a write of each place that the reference id may write. The reference itself is not a borrower the write
 * conflicts with, since the write goes through it; the other holders of the place are.
 */
function withWritesTo(flow: Flow, id: number): Flow {
  return [...loansOf(flow, id)].filter(([, writable]) => writable).reduce((current, [owner]) => {
    const name = [...current.scope].find(([, entry]) => entry.id === owner)?.[0];
    if (name === undefined) return current;

    const write = accessAt(current, name, owner, true, false);
    return withEvent(current, { ...write, borrowers: write.borrowers.filter((borrower) => borrower.id !== id) });
  }, flow);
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

/**
 * The subject of a let of a pattern. A module is never moved: a borrowing or &mut pattern borrows it, with a writable loan for &mut,
 * and a by-name pattern only reads the fields it copies and the methods it binds, so it borrows it too. Other values are moved.
 */
function walkPatternSubject(source: string, stmt: LetPatternStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  if (stmt.pattern.writable === true && stmt.value.kind === ExprKind.Identifier) {
    return walkRef(source, { ...borrowedSubject(stmt.value.name), writable: true }, flow, NESTED_WALK.expr);
  }
  if (stmt.pattern.borrowed === true || stmt.pattern.module === true) return walkBorrowed(NESTED_WALK, source, stmt.value, flow);

  return walkExpr(source, stmt.value, flow, stmt.test !== true);
}

/** A let of a pattern moves its value whole, except a pattern test's let, which only reads it, and a module, which is never moved. Then it binds each name. */
function walkLetPattern(source: string, stmt: LetPatternStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkPatternSubject(source, stmt, flow);
  if (!value.ok) return value;

  // A pattern test only reads its subject, and a module keeps its fields, so their names are views.
  const views = stmt.test === true || stmt.pattern.module === true;
  const bound = boundNames(FILES.check, source, stmt.pattern, kindOf(source, stmt.value, kindsOf(flow)), stmt.lenient === true);
  if (!bound.ok) return bound;

  const moves = stmt.pattern.borrowed !== true && stmt.pattern.module !== true && stmt.test !== true && bound.value.some((name) => movesOnRead(name.kind));
  const taken = moves ? takeParts(source, value.value, ownFamilies(kindOf(source, stmt.value, kindsOf(flow)))) : ok(value.value);
  if (!taken.ok) return taken;

  // What no name takes ends here.
  const subject = kindOf(source, stmt.value, kindsOf(flow));
  const takes = !views && stmt.pattern.borrowed !== true;
  const rest = takes ? endValues(source, taken.value, restFamilies(subject, stmt.pattern)) : taken;
  if (!rest.ok) return rest;

  const declared = bound.value.reduce((next, name) => declare(next, name.name, name.kind, loansOfKind(name.kind, value.value.result)), rest.value);
  return ok(views ? asViews(declared, bound.value.map((name) => name.name)) : declared);
}
