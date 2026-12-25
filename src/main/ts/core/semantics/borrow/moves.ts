import { isDeepStrictEqual } from "node:util";
import { echoInput, FILES, interpretError, InterpretTuffReason, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import type { MatchArm } from "../../syntax/base/ast.ts";
import { armKind } from "../control/match.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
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
  withTake,
  withEvent,
  rebound,
  withResult,
  stored,
  storedIn,
  leave,
  merge,
  usable,
} from "./state/flow.ts";
import type { TypeTable } from "../state/query.ts";
import { kindOfType } from "../types/type-test.ts";
import { operatorExpansion } from "../state/struct-equality.ts";
import { loansOfKind, NO_LOANS, unionLoans, type Loans } from "./state/loans.ts";
import { EventKind, borrowConflicts, outlives, useAfterMove } from "./state/borrow-conflicts.ts";
import { movedReads } from "../types/move-reads.ts";
import { copyValues, receiverMoved, endValues, ownFamilies, partFamilies, partKind, reachableFamilies, SOME_ELEMENT, takeParts, WHOLE } from "./drops/drop-effects.ts";
import { pendingDrop, replayDrops, replayParamDrops, replayOnExits, type PendingDrop } from "./drops/drop-points.ts";
import {
  accessProblem,
  firstPath,
  nounFor,
  walkCall,
  walkElements,
  walkFnName,
  walkFn,
  walkIndexes,
  walkRef,
} from "./walk-borrows.ts";
import { methodRunStarting, runStarting } from "../functions/recursion.ts";
import { declareEntry, type Summary } from "./state/flow.ts";
import { signatureKey } from "../calls/signature/signature.ts";
import { methodEntryKey } from "./methods/walk-method.ts";
import { walkLambda } from "./walk-lambda.ts";
import { walkOutFn } from "./methods/walk-method.ts";
import { isRefKind, type Kind } from "../types/base/kinds.ts";
import { walkDiscarded, walkLetPattern } from "./walk-patterns.ts";
import { walkFor, walkWhile, type LoopWalk } from "./walk-loops.ts";
import { walkLoopExit, walkYield } from "./state/walk-exits.ts";
import { endBlock, walkIf, walkIfStatement, walkMatch } from "./walk-branches.ts";
import { declaredNames, lastUse } from "../drop/last-use.ts";
import { accessChain, indexesOf, isFresh, isPlace } from "../../syntax/base/access.ts";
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
} from "../../syntax/base/ast.ts";
import { type Turn, done, goOn, loopResults, eachResult, whenResult } from "../../diagnostics/result-loops.ts";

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
  return flow.map((flowValue) => withResult(flowValue, NO_LOANS));
}

/**
 * The kind of an expression at this point: the answer of a query, which reads the names as they are here. A query carries
 * none of the marks that the check's names do, so where it is refused, or finds no kind, the kind that the check recorded
 * is the answer. A refusal with nothing recorded is a bug, since the check has accepted the expression.
 */
function kindAt(source: string, expr: Expr, flow: Flow): Result<Kind | undefined, InterpretTuffError> {
  const recorded = flow.types?.get(expr);
  return kindOf(source, expr, kindsOf(flow)).match<Result<Kind | undefined, InterpretTuffError>>(
    (kind) => ok(kind ?? recorded),
    (error) => (recorded === undefined ? err(unknownKind(source, error)) : ok(recorded)),
  );
}

/** The error for an expression that the check accepted, and whose kind the borrow check cannot find. */
function unknownKind(source: string, refusal: InterpretTuffError): InterpretTuffError {
  return interpretError(InterpretTuffReason.InternalError, FILES.check, echoInput(source), `the borrow check could not find the kind of an expression that the check accepted, since ${refusal.cause}`, "the borrow check reads a kind by checking the expression again, and without it moves cannot be checked.", "report the source as a bug in tuffc.");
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
  if (expr.kind === ExprKind.Literal || expr.kind === ExprKind.Boolean || expr.kind === ExprKind.Text || expr.kind === ExprKind.Void || expr.kind === ExprKind.Host) return ok(withResult(flow, NO_LOANS));
  if (expr.kind === ExprKind.ThisScope) return walkThis(source, flow, expr.out === true);
  if (expr.kind === ExprKind.Identifier) {
    if (moving && movesOnRead(flow.scope.get(expr.name)?.kind)) movedReads.add(expr);

    return walkName(source, expr.name, flow, moving);
  }
  if (expr.kind === ExprKind.Ref) return walkRef(source, expr, flow, walkExpr);
  // A contract object holds its reference, so it borrows what the reference does.
  if (expr.kind === ExprKind.ContractObject) return walkExpr(source, expr.value, flow, moving);
  if (expr.kind === ExprKind.Deref) {
    return walkExpr(source, expr.operand, flow, false).andThen((operand) => kindAt(source, expr, operand).map((kind) => withResult(operand, loansOfKind(kind, operand.result))));
  }
  if (expr.kind === ExprKind.Index || expr.kind === ExprKind.Field) return walkAccess(source, expr, flow, moving);
  if (expr.kind === ExprKind.Struct) return walkElements(source, expr.fields.map((field) => field.value), flow, walkExpr);
  // The operand of a type test that no place holds ends once it has been tested.
  if (expr.kind === ExprKind.Is && isFresh(expr.operand)) return plain(walkDiscarded(NESTED_WALK, source, expr.operand, flow));
  if (expr.kind === ExprKind.Not) return plain(walkExpr(source, expr.operand, flow, false));
  if (expr.kind === ExprKind.Is || expr.kind === ExprKind.IsPattern) return plain(walkExpr(source, expr.operand, flow, false));
  if (expr.kind === ExprKind.Binary) {
    // Both operands are read even when the expression stands for one that reads neither, such as an empty struct's ==.
    return walkExpr(source, expr.left, flow, false).andThen((left) => {
      const right = walkExpr(source, expr.right, left, false);
      return right.andThen((rightValue) => {
        const expansion = operatorExpansion(expr);
        // The right operand may not run, so a path that leaves there does not end the path of the expression.
        const after = expansion === undefined ? right : walkExpr(source, expansion, rightValue, false);
        return plain(after).map((walked) => ({ ...walked, unreachable: left.unreachable }));
      });
    });
  }
  if (expr.kind === ExprKind.Block) {
    return walkStatements(source, expr.statements, flow, expr.result).andThen((inner) => (inner.unreachable === true ? ok(withResult(inner, NO_LOANS)) : walkExpr(source, expr.result, inner, moving)).andThen((result) => endBlock(NESTED_WALK, source, flow, result)));
  }
  if (expr.kind === ExprKind.If) return walkIf(NESTED_WALK, source, expr, flow, moving);
  if (expr.kind === ExprKind.Match) return walkMatch(NESTED_WALK, source, expr, flow, moving);
  if (expr.kind === ExprKind.Call) return walkCall(source, expr, flow, walkExpr);
  // A closure reads the names it sees by reference, and its body is checked where it is written, so it moves nothing here.
  if (expr.kind === ExprKind.Lambda) return walkLambda(source, expr, flow, { walk: walkExpr, accessProblem, walkFnName });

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

  return whenResult(move && entry.view === true, () => {
    return copyValues(source, flow, reachableFamilies(entry.kind)).map(() => undefined);
  }).andThen(() => {
    const used = withEvent(flow, { kind: EventKind.Use, id: entry.id });
    const next = withEvent(used, accessAt(used, name, entry.id, move, move));
    const read = withResult(next, loansOfKind(entry.kind, loansOf(next, entry.id)));
    if (!move) return ok(read);

    return ok(withMoved(withTake(read, entry.id), entry.id, new Set([""])));
  });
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
  return eachResult(names, (name) => {
    return walkName(source, name, current, true).andThen((step) => {
      loans.push(step.result);
      current = step;
      return ok(undefined);
    });
  }).map(() => withResult(current, unionLoans(loans)));
}

/** Whether a chain of [index] and .field passes through a reference, so what it reads is not part of its name. */
function passesRef(source: string, expr: IndexExpr | FieldExpr, flow: Flow): Result<boolean, InterpretTuffError> {
  const target = expr.target;
  return kindAt(source, target, flow).andThen((kind) => {
    if (kind !== undefined && isRefKind(kind)) return ok(true);

    return target.kind === ExprKind.Index || target.kind === ExprKind.Field ? passesRef(source, target, flow) : ok(false);
  });
}

/** Walks a chain of [index] and .field. Moving an array or struct out of a part of its name moves that part's path. */
function walkAccess(source: string, expr: IndexExpr | FieldExpr, flow: Flow, moving: boolean): Result<Flow, InterpretTuffError> {
  const chain = accessChain(expr);
  return walkIndexes(source, indexesOf(chain.path), flow, walkExpr).andThen((indexed) => {
    if (chain.root.kind !== ExprKind.Identifier) {
      const walked = walkExpr(source, chain.root, indexed, false);
      return walked.andThen((walkedValue) => kindAt(source, expr, walkedValue).andThen((part) => passesRef(source, expr, walkedValue).andThen((through) => kindAt(source, chain.root, walkedValue).andThen((rootKind) => {
        // A part taken from a value that was just made has no other owner. From any other expression, something may still hold it.
        const fresh = isFresh(chain.root);
        const taken = moving && movesOnRead(part);
        const move = taken && fresh && !through;
        const root = taken && !move ? copyValues(source, walkedValue, reachableFamilies(part)) : move ? takeParts(source, walkedValue, partFamilies(rootKind, chain.path)) : walked;
        return root.andThen((rootValue) => {
          // The run marks a part that is taken as gone, and then ends the temporary it was part of.
          if (move) movedReads.add(expr);

          return (fresh ? endValues(source, rootValue, reachableFamilies(rootKind)) : root).andThen((ended) => kindAt(source, expr, ended).map((kind) => withResult(ended, loansOfKind(kind, walkedValue.result))));
        });
      }))));
    }

    const current = indexed;
    const name = chain.root.name;
    const entry = current.scope.get(name);
    if (entry === undefined) return ok(withResult(current, NO_LOANS));

    const problem = accessProblem(source, name, entry, current);
    if (problem !== undefined) return err(problem);

    return kindAt(source, expr, current).andThen((kind) => passesRef(source, expr, current).andThen((through) => {
      const taken = moving && movesOnRead(kind);
      const copy = taken && (entry.view === true || through);
      const move = taken && !through;
      const copied = copy ? copyValues(source, current, reachableFamilies(kind)) : ok(current);
      return copied.andThen((copiedValue) => {
        return (move ? takeParts(source, copiedValue, partFamilies(entry.kind, chain.path)) : copied).andThen((owned) => {
          const used = withEvent(owned, { kind: EventKind.Use, id: entry.id });
          const next = withEvent(used, accessAt(used, name, entry.id, move, move));
          const read = withResult(next, loansOfKind(kind, loansOf(next, entry.id)));
          if (!move) return ok(read);

          // The run marks the part as gone, so the value it was part of does not drop it.
          movedReads.add(expr);
          const path = literalPath(chain.path);
          const paths = path === undefined ? [WHOLE, SOME_ELEMENT] : [path];
          return ok(withMoved(withTake(read, entry.id), entry.id, new Set([...(current.moved.get(entry.id) ?? []), ...paths])));
        });
      });
    }));
  });
}

/** The result of a block that ends in no value. */
const VOID_RESULT: Expr = { kind: ExprKind.Void };

/** Whether what a fn does reaches nothing outside its body but other fns, whose ids are given. */
function isQuiet(summary: Summary | undefined, fns: ReadonlySet<number>): boolean {
  if (summary === undefined) return true;

  const lists = [summary.accesses, summary.stores, summary.takes, summary.drops, summary.copies, summary.parts, summary.holds];
  return lists.every((list) => (list?.length ?? 0) === 0) && summary.uses.every((id) => fns.has(id)) && summary.params.every((loans) => loans.size === 0);
}

/**
 * The flow at the start of a run, in which the fns called ahead of their place have what their bodies do. The run is walked
 * on the side until what each of them does stops changing, since each may do what another does.
 */
function walkAhead(source: string, first: Statement, flow: Flow): Result<Flow, InterpretTuffError> {
  const fns = runStarting(first);
  const methods = methodRunStarting(first);
  const run = fns ?? methods;
  if (run === undefined || run.ahead.length === 0) return ok(flow);

  const members: readonly Statement[] = run.members;
  const ahead: readonly Statement[] = run.ahead;
  const keys = ahead.flatMap((stmt) => {
    if (stmt.kind === StatementKind.OutFn) return [methodEntryKey(stmt.name)];

    return stmt.kind === StatementKind.Fn ? [signatureKey(stmt.name)] : [];
  });
  let seen: readonly (Summary | undefined)[] = [];
  let passes = 0;
  return loopResults<Flow, Flow, InterpretTuffError>(flow, (seed) => {
    let trial = seed;
    return eachResult(members, (member) =>
      walkStatement(source, member, trial).map((next) => {
        trial = next;
      }),
    ).map(() => {
      const start: Flow = { ...flow, effects: trial.effects };
      const next = keys.reduce((known, key) => {
        const entry = trial.scope.get(key);
        return entry === undefined ? known : declareEntry(known, key, { ...entry, id: known.next }, trial.holders.get(entry.id)?.loans ?? NO_LOANS);
      }, start);
      const summaries = keys.map((key) => next.scope.get(key)?.summary);
      passes += 1;
      const fns = new Set([...trial.scope.values()].flatMap((entry) => (entry.signature === undefined ? [] : [entry.id])));
      // Fns that reach nothing outside them are settled at once, so that runs nested in runs are not walked over and over.
      if (summaries.every((summary) => isQuiet(summary, fns)) || isDeepStrictEqual(summaries, seen) || passes > members.length + 1) return done(next);

      seen = summaries;
      return goOn(next);
    });
  });
}

/**
 * Walks statements in order. Each let adds its name for the statements after it, and a let of a struct with a drop makes
 * that drop due after its last use, which is replayed at that point. result is the value of the block, which is read last.
 */
function walkStatements(source: string, statements: readonly Statement[], flow: Flow, result: Expr = VOID_RESULT): Result<Flow, InterpretTuffError> {
  let current = flow;
  const pending: PendingDrop[] = [];
  return loopResults<number, Flow, InterpretTuffError>(0, (index) => {
    const stmt = statements[index];
    if (stmt === undefined) return replayDrops(source, pending, statements.length, current).map((ended) => done(ended));

    return walkAhead(source, stmt, current)
      .andThen((ahead) => {
        current = ahead;
        return walkStatement(source, stmt, current);
      })
      .andThen((next) => replayOnExits(source, pending, index, current, next))
      .andThen((left): Result<Turn<number, Flow>, InterpretTuffError> => {
        current = left;
        // A yield on every path leaves the block, so the statements after it are not on this path.
        if (current.unreachable === true) return ok(done(current));

        for (const name of declaredNames(stmt)) {
          const drop = pendingDrop(current, name, lastUse(name, statements, index, result));
          if (drop !== undefined) pending.push(drop);
        }

        return replayDrops(source, pending, index, current).map((replayed) => {
          current = replayed;
          return goOn(index + 1);
        });
      });
  });
}

/** Walks one statement and returns the flow the statements after it see. */
function walkStatement(source: string, stmt: Statement, flow: Flow): Result<Flow, InterpretTuffError> {
  if (stmt.kind === StatementKind.Expression) return walkDiscarded(NESTED_WALK, source, stmt.value, flow);
  // A yielded value leaves its block, as the result of a block does.
  if (stmt.kind === StatementKind.Yield || stmt.kind === StatementKind.Return) return walkYield(source, stmt, flow, walkExpr);
  if (stmt.kind === StatementKind.Break || stmt.kind === StatementKind.Continue) return walkLoopExit(stmt, flow);
  if (stmt.kind === StatementKind.Fn) return walkFn(source, stmt, flow, walkExpr, replayParamDrops);
  if (stmt.kind === StatementKind.OutFn) return walkOutFn(source, stmt, flow, walkExpr);
  if (stmt.kind === StatementKind.Satisfies) return ok(flow);
  if (stmt.kind === StatementKind.Namespace) {
    return walkStatements(source, stmt.statements, flow).map((inner) => exportEntries(stmt, flow, inner));
  }
  if (stmt.kind === StatementKind.Let) {
    const value = walkExpr(source, stmt.value, flow, true);
    return value.andThen((valueValue) => (stmt.annotation === undefined ? kindAt(source, stmt.value, flow) : ok(kindOfType(stmt.annotation))).map((kind) => {
      const declared = declare(valueValue, stmt.name, kind, loansOfKind(kind, valueValue.result));
      return stmt.out === true || stmt.captured === true ? withOutEntry(declared, stmt.name, stmt.mutable) : declared;
    }));
  }
  if (stmt.kind === StatementKind.LetPattern) return walkLetPattern(NESTED_WALK, source, stmt, flow);
  if (stmt.kind === StatementKind.Assign) return walkAssign(source, stmt, flow);
  if (stmt.kind === StatementKind.AssignElement) return walkAssignElement(source, stmt, flow);
  if (stmt.kind === StatementKind.AssignDeref) return walkAssignDeref(source, stmt, flow);
  if (stmt.kind === StatementKind.Block) {
    return walkStatements(source, stmt.statements, flow).andThen((inner) => close(source, flow, withResult(inner, NO_LOANS)));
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
  kindOf: (source, expr, flow) => kindAt(source, expr, flow),
};

/** Walks NAME = value. The value moves, and a whole new value makes NAME usable again. */
function walkAssign(source: string, stmt: AssignStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  return value.andThen((valueValue) => {
    const entry = valueValue.scope.get(stmt.name);
    if (entry === undefined) return ok(valueValue);

    const loans = loansOfKind(entry.kind, valueValue.result);
    // The value that the name held is dropped as the new one takes its place.
    const whole = valueValue.surely?.has(entry.id) === true;
    return (whole ? ok(valueValue) : endValues(source, valueValue, reachableFamilies(entry.kind))).andThen((ended) => {
      const written = withEvent(ended, accessAt(ended, stmt.name, entry.id, true, false));
      return ok(withMoved(rebound(written, entry.id, stmt.name, loans), entry.id, new Set<string>()));
    });
  });
}

/**
 * Walks NAME[index].field... = value. The part's path must not lie inside a moved
 * path, and it becomes usable again when it is the moved path itself.
 */
function walkAssignElement(source: string, stmt: AssignElementStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  return value.andThen((valueValue) => walkIndexes(source, indexesOf(stmt.path), valueValue, walkExpr).andThen((indexed) => {
    const entry = indexed.scope.get(stmt.name);
    if (entry === undefined) return ok(indexed);

    const held = literalPath(stmt.path);
    const replaced = held !== undefined && indexed.moved.get(entry.id)?.has(held) === true ? [] : reachableFamilies(partKind(entry.kind, stmt.path));
    return endValues(source, indexed, replaced).andThen((dropped) => {
      const current = stored(dropped, entry.id, valueValue.result);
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
    });
  }));
}

/** Walks *TARGET = value. The value moves, and whatever TARGET borrows with &mut may now hold what it borrows. */
function walkAssignDeref(source: string, stmt: AssignDerefStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkExpr(source, stmt.value, flow, true);
  return value.andThen((valueValue) => {
    const target = walkExpr(source, stmt.target, valueValue, false);
    return target.andThen((targetValue) => {
      const owners = [...targetValue.result].filter(([, writable]) => writable).map(([owner]) => owner);
      return kindAt(source, stmt.target, targetValue).andThen((through) => {
        const replaced = through !== undefined && isRefKind(through) ? reachableFamilies(through.referent) : [];
        return endValues(source, targetValue, replaced).map((dropped) => storedIn(dropped, owners, valueValue.result));
      });
    });
  });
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
function walkProgram(source: string, expr: Expr, start: Flow): Result<Flow, InterpretTuffError> {
  if (expr.kind !== ExprKind.Block) return walkExpr(source, expr, start, false);

  const statements = walkStatements(source, expr.statements, start, expr.result);
  return statements.andThen((statementsValue) => walkExpr(source, expr.result, statementsValue, false));
}

/** Checks a whole program for moves and writes that conflict with borrows used later, for uses of moved arrays, and for references that outlive what they borrow. */
export function checkMoves(source: string, expr: Expr, types: TypeTable): Result<undefined, InterpretTuffError> {
  return walkProgram(source, expr, { ...START, types }).andThen((result) => {
    const conflict = borrowConflicts(source, result.events);
    if (conflict !== undefined) return err(conflict);

    return ok(undefined);
  });
}
