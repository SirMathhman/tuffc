// The move check's walks of branches: if expressions and statements, and match expressions. Each path of a branch starts from the same flow,
// and the paths join after it, so a name moved on one path is moved after the branch.
import { FILES, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import { boundNames, borrowedSubject } from "../control/patterns.ts";
import { armKind } from "../control/match.ts";
import { type Flow, asViews, declare, withResult } from "./state/flow.ts";
import { NO_LOANS, loansOfKind } from "./state/loans.ts";
import { endValues, reachableFamilies, restFamilies } from "./drops/drop-effects.ts";
import { pendingDrop, replayDrops, replayOnExits } from "./drops/drop-points.ts";
import { isFresh } from "../../syntax/base/access.ts";
import { walkRef } from "./walk-borrows.ts";
import { joinExits, joinPaths } from "./state/walk-exits.ts";
import type { LoopWalk } from "./walk-loops.ts";
import { ExprKind, StatementKind, type Expr, type IfExpr, type IfStatement, type MatchArm, type MatchExpr } from "../../syntax/base/ast.ts";
import type { Kind } from "../types/base/kinds.ts";
import { operatorExpansion } from "../state/struct-equality.ts";
import { eachResult } from "../../diagnostics/result-loops.ts";

/** The walks a branch needs. They are passed in, so this module does not import the move check. */
export type BranchWalk = LoopWalk;

/** The flow where paths split, for a path after an earlier one: its new bindings take ids of their own. */
export function sibling(split: Flow, earlier: Flow | undefined): Flow {
  return earlier === undefined ? split : { ...split, next: earlier.next };
}

/**
 * Ends a block: the paths that yield out of it are merged in, then the block closes. Its statements have ended, so its flow is
 * reachable again after it. A path that returns or breaks leaves more than the block, so its exit passes on to the end of the fn body or of the loop.
 */
export function endBlock(walk: BranchWalk, source: string, outer: Flow, inner: Flow): Result<Flow, InterpretTuffError> {
  const yields = (inner.exits ?? []).filter((exit) => exit.origin?.kind === StatementKind.Yield);
  const passing = (inner.exits ?? []).filter((exit) => exit.origin?.kind !== StatementKind.Yield);
  return walk.close(source, outer, joinExits(outer, inner, yields)).map((closed) => ({ ...closed, exits: passing, unreachable: inner.unreachable === true && yields.length === 0 }));
}

/** Walks an if-expression: the condition, then both branches, whose effects join. */
export function walkIf(walk: BranchWalk, source: string, expr: IfExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  return walk.expr(source, expr.condition, flow, false).andThen((condition) => walk.expr(source, expr.thenBranch, condition, moving).andThen((thenFlow) => walk.expr(source, expr.elseBranch, sibling(condition, thenFlow), moving).map((elseFlow) => joinPaths(condition, thenFlow, elseFlow))));
}

/** Walks if (condition) branch [else branch]. Either branch may run, so their effects join. */
export function walkIfStatement(walk: BranchWalk, source: string, stmt: IfStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  return walk.expr(source, stmt.condition, flow, false).andThen((condition) => walk.statements(source, stmt.thenBranch, condition).andThen((thenPart) => walk.statements(source, stmt.elseBranch ?? [], sibling(condition, thenPart)).andThen((elsePart) => walk.close(source, condition, withResult(thenPart, NO_LOANS)).andThen((thenClosed) => walk.close(source, condition, withResult(elsePart, NO_LOANS)).map((elseClosed) => joinPaths(condition, thenClosed, elseClosed))))));
}

/**
 * Walks a match: the value is moved as a let's value is, then each case from the same flow, whose
 * effects join. A shape case declares the names it binds for its own value.
 */
export function walkMatch(walk: BranchWalk, source: string, expr: MatchExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const moves = expr.arms.some((arm) => arm.shape !== undefined && arm.shape.borrowed !== true);
  // The cases compare the value before any case takes it, so their names are read where the value has not moved yet.
  const compared = walk.expr(source, expr.scrutinee, flow, false).andThen((read) => eachResult(expr.arms, ({ pattern }) => {
    return pattern === undefined ? ok(undefined) : walk.expr(source, operatorExpansion(pattern) ?? pattern, read, false).map(() => undefined);
  }));
  const value = compared.andThen(() => walk.expr(source, expr.scrutinee, flow, moves));
  return value.andThen((valueValue) => walk.kindOf(source, expr.scrutinee, flow).andThen((scrutinee) => {
    let joined: Flow | undefined;
    return eachResult(expr.arms, (arm) => {
      return walkArm(walk, source, arm, expr.scrutinee, scrutinee, valueValue, sibling(valueValue, joined), moving, moves).andThen((armFlow) => {
        joined = joined === undefined ? armFlow : joinPaths(valueValue, joined, armFlow);
        return ok(undefined);
      });
    }).map(() => joined ?? valueValue);
  }));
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
  const { shape } = arm;
  if (shape === undefined) {
    const rest = takes ? endValues(source, base, reachableFamilies(scrutinee)) : ok(base);
    return rest.andThen((restValue) => walk.expr(source, arm.value, restValue, moving));
  }

  return boundNames(FILES.check, source, shape, armKind(arm, scrutinee), false).andThen((bound) => {
    const held = shape.borrowed === true ? walkBorrowed(walk, source, subjectExpr, base) : ok(withResult(base, subject.result));
    return held.andThen((heldValue) => {
      const owned = takes && shape.borrowed !== true;
      return (owned ? endValues(source, heldValue, restFamilies(armKind(arm, scrutinee), shape)) : held).andThen((rest) => {
        const declared = bound.reduce(
          (next, name) => declare(next, name.name, name.kind, loansOfKind(name.kind, heldValue.result)),
          rest,
        );
        // A subject that no case takes still owns what the names see.
        const names = bound.map((name) => name.name);
        const seen = owned ? declared : asViews(declared, names);
        const value = walk.expr(source, arm.value, seen, moving);
        return value.andThen((valueValue) => {
          // The names that own their parts end with the case.
          const pending = names.map((name) => pendingDrop(seen, name, 0)).filter((drop) => drop !== undefined);
          return replayOnExits(source, pending, 0, seen, valueValue).andThen((left) => replayDrops(source, pending, 0, left).andThen((ended) => walk.close(source, base, withResult(ended, valueValue.result))));
        });
      });
    });
  });
}

/** Walks the subject of a borrowing pattern: a name is borrowed, so its loans are kept and nothing is moved. */
export function walkBorrowed(walk: BranchWalk, source: string, subject: Expr, flow: Flow): Result<Flow, InterpretTuffError> {
  if (subject.kind !== ExprKind.Identifier) return walk.expr(source, subject, flow, false);

  return walkRef(source, borrowedSubject(subject.name), flow, walk.expr);
}
