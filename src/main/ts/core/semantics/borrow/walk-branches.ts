// The move check's walks of branches: if expressions and statements, and match expressions. Each path of a branch starts from the same flow,
// and the paths join after it, so a name moved on one path is moved after the branch.
import { FILES, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import { boundNames, borrowedSubject } from "../control/patterns.ts";
import { armKind } from "../control/match.ts";
import { type Flow, asViews, declare, merge, withResult } from "./state/flow.ts";
import { NO_LOANS, loansOfKind } from "./state/loans.ts";
import { endValues, reachableFamilies, restFamilies } from "./drops/drop-effects.ts";
import { pendingDrop, replayDrops, replayOnExits } from "./drops/drop-points.ts";
import { isFresh } from "../../syntax/base/access.ts";
import { walkRef } from "./walk-borrows.ts";
import { joinExits, joinPaths } from "./state/walk-yield.ts";
import type { LoopWalk } from "./walk-loops.ts";
import { ExprKind, StatementKind, type Expr, type IfExpr, type IfStatement, type MatchArm, type MatchExpr } from "../../syntax/base/ast.ts";
import type { Kind } from "../types/base/kinds.ts";

/** The walks a branch needs. They are passed in, so this module does not import the move check. */
export type BranchWalk = LoopWalk;

/** The flow where paths split, for a path after an earlier one: its new bindings take ids of their own. */
export function sibling(split: Flow, earlier: Flow | undefined): Flow {
  return earlier === undefined ? split : { ...split, next: earlier.next };
}

/**
 * Ends a block: the paths that yield out of it are merged in, then the block closes. Its statements have ended, so its flow is
 * reachable again after it. A path that returns leaves the whole fn body, so its exit passes on to the body's end.
 */
export function endBlock(walk: BranchWalk, source: string, outer: Flow, inner: Flow): Result<Flow, InterpretTuffError> {
  const yields = (inner.exits ?? []).filter((exit) => exit.origin?.kind !== StatementKind.Return);
  const returns = (inner.exits ?? []).filter((exit) => exit.origin?.kind === StatementKind.Return);
  const closed = walk.close(source, outer, joinExits(outer, inner, yields));
  if (!closed.ok) return closed;

  return ok({ ...closed.value, exits: returns, unreachable: false });
}

/** Walks an if-expression: the condition, then both branches, whose effects join. */
export function walkIf(walk: BranchWalk, source: string, expr: IfExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const condition = walk.expr(source, expr.condition, flow, false);
  if (!condition.ok) return condition;

  const thenFlow = walk.expr(source, expr.thenBranch, condition.value, moving);
  if (!thenFlow.ok) return thenFlow;

  const elseFlow = walk.expr(source, expr.elseBranch, sibling(condition.value, thenFlow.value), moving);
  if (!elseFlow.ok) return elseFlow;

  return ok(merge(condition.value, thenFlow.value, elseFlow.value));
}

/** Walks if (condition) branch [else branch]. Either branch may run, so their effects join. */
export function walkIfStatement(walk: BranchWalk, source: string, stmt: IfStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const condition = walk.expr(source, stmt.condition, flow, false);
  if (!condition.ok) return condition;

  const thenPart = walk.statements(source, stmt.thenBranch, condition.value);
  if (!thenPart.ok) return thenPart;

  const elsePart = walk.statements(source, stmt.elseBranch ?? [], sibling(condition.value, thenPart.value));
  if (!elsePart.ok) return elsePart;

  const thenClosed = walk.close(source, condition.value, withResult(thenPart.value, NO_LOANS));
  if (!thenClosed.ok) return thenClosed;

  const elseClosed = walk.close(source, condition.value, withResult(elsePart.value, NO_LOANS));
  if (!elseClosed.ok) return elseClosed;

  return ok(joinPaths(condition.value, thenClosed.value, elseClosed.value));
}

/**
 * Walks a match: the value is moved as a let's value is, then each case from the same flow, whose
 * effects join. A shape case declares the names it binds for its own value.
 */
export function walkMatch(walk: BranchWalk, source: string, expr: MatchExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const moves = expr.arms.some((arm) => arm.shape !== undefined && arm.shape.borrowed !== true);
  const value = walk.expr(source, expr.scrutinee, flow, moves);
  if (!value.ok) return value;

  const scrutinee = walk.kindOf(source, expr.scrutinee, flow);
  let joined: Flow | undefined;
  for (const arm of expr.arms) {
    const armFlow = walkArm(walk, source, arm, expr.scrutinee, scrutinee, value.value, sibling(value.value, joined), moving, moves);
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
  walk: BranchWalk,
  source: string,
  arm: MatchArm,
  subjectExpr: Expr,
  scrutinee: Kind | undefined,
  subject: Flow,
  base: Flow,
  moving: boolean,
  subjectMoves: boolean,
): Result<Flow, InterpretTuffError> {
  // The match takes a new value, or one that some case moves out of its name, so what no name of this case takes ends here.
  const takes = subjectMoves || isFresh(subjectExpr);
  if (arm.shape === undefined) {
    const rest = takes ? endValues(source, base, reachableFamilies(scrutinee)) : ok(base);
    return rest.ok ? walk.expr(source, arm.value, rest.value, moving) : rest;
  }

  const bound = boundNames(FILES.check, source, arm.shape, armKind(arm, scrutinee), false);
  if (!bound.ok) return bound;

  const held = arm.shape.borrowed === true ? walkBorrowed(walk, source, subjectExpr, base) : ok(withResult(base, subject.result));
  if (!held.ok) return held;

  const owned = takes && arm.shape.borrowed !== true;
  const rest = owned ? endValues(source, held.value, restFamilies(armKind(arm, scrutinee), arm.shape)) : held;
  if (!rest.ok) return rest;

  const declared = bound.value.reduce(
    (next, name) => declare(next, name.name, name.kind, loansOfKind(name.kind, held.value.result)),
    rest.value,
  );
  // A subject that no case takes still owns what the names see.
  const names = bound.value.map((name) => name.name);
  const seen = owned ? declared : asViews(declared, names);
  const value = walk.expr(source, arm.value, seen, moving);
  if (!value.ok) return value;

  // The names that own their parts end with the case.
  const pending = names.map((name) => pendingDrop(seen, name, 0)).filter((drop) => drop !== undefined);
  const left = replayOnExits(source, pending, 0, seen, value.value);
  if (!left.ok) return left;

  const ended = replayDrops(source, pending, 0, left.value);
  if (!ended.ok) return ended;

  return walk.close(source, base, withResult(ended.value, value.value.result));
}

/** Walks the subject of a borrowing pattern: a name is borrowed, so its loans are kept and nothing is moved. */
export function walkBorrowed(walk: BranchWalk, source: string, subject: Expr, flow: Flow): Result<Flow, InterpretTuffError> {
  if (subject.kind !== ExprKind.Identifier) return walk.expr(source, subject, flow, false);

  return walkRef(source, borrowedSubject(subject.name), flow, walk.expr);
}
