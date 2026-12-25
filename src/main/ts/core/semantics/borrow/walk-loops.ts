// The move check's walks of loops. A loop body may run many times, so each loop is walked until the flow it leaves settles:
// the names declared before the loop keep the same moves and borrows from one run to the next.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import { endValues, reachableFamilies } from "./drops/drop-effects.ts";
import { accessChain, isTemporary } from "../../syntax/base/access.ts";
import { ExprKind, type Expr, type ForStatement, type Statement, type WhileStatement } from "../../syntax/base/ast.ts";
import { arrayOf, type Kind } from "../types/base/kinds.ts";
import { EventKind, LOOP_BORROWER } from "./state/borrow-conflicts.ts";
import { NO_LOANS, loansOfKind } from "./state/loans.ts";
import { asViews, declare, leave, settled, withEvent, withHolder, withResult, type Flow } from "./state/flow.ts";
import { joinPaths, withLoopExits, withContinues } from "./state/walk-exits.ts";
import { walkRef, type Walk } from "./walk-borrows.ts";
import { done, goOn, loopResults } from "../../diagnostics/result-loops.ts";

/** The walks of the move check that loops use. They are passed in, so this module does not import the move check. */
export interface LoopWalk {
  readonly expr: Walk;
  readonly statements: (source: string, statements: readonly Statement[], flow: Flow) => Result<Flow, InterpretTuffError>;
  readonly close: (source: string, outer: Flow, inner: Flow) => Result<Flow, InterpretTuffError>;
  readonly kindOf: (source: string, expr: Expr, flow: Flow) => Result<Kind | undefined, InterpretTuffError>;
}

type Walked = Result<Flow, InterpretTuffError>;

/** Walks one run of a loop body, which is a scope of its own: the names it declares end with the run. */
function walkBody(source: string, statements: readonly Statement[], flow: Flow, walk: LoopWalk): Walked {
  return walk.statements(source, statements, flow).andThen((inner) => walk.close(source, flow, withResult(withContinues(flow, inner), NO_LOANS)));
}

/**
 * Walks the runs of a loop from the flow it is entered with, and then from each flow a run leaves, until a run leaves
 * the names declared before the mark unchanged. Moves and borrows only grow, so this ends.
 */
function untilSettled(enter: Flow, run: (entry: Flow) => Walked, mark: number): Walked {
  return run(enter).andThen((first) => loopResults(joinPaths(enter, enter, first), (entry) => run(entry).map((again) => {
    const next = joinPaths(entry, entry, leave(entry, again));
    return settled(entry, next, mark) ? done(next) : goOn(next);
  })));
}

/** Walks a while loop: the condition, then the body, on each run. */
export function walkWhile(source: string, stmt: WhileStatement, flow: Flow, walk: LoopWalk): Walked {
  return withLoopExits(flow, (start) => untilSettled(start, (entry) => {
    return walk.expr(source, stmt.condition, entry, false).andThen((condition) => walkBody(source, stmt.body, condition, walk));
  }, start.next));
}

/** The name at the root of a place such as a in a.items[0], or undefined when the place does not start at a name. */
function rootName(expr: Expr): string | undefined {
  const root = accessChain(expr).root;
  return root.kind === ExprKind.Identifier ? root.name : undefined;
}

/**
 * Walks a for loop. The loop borrows its array for the whole loop: the holder it keeps borrows the root name of the array,
 * and each run of the body ends with a use of that holder, so a write, move or &mut borrow of the array in the body is a
 * conflict. The element is a copy, so it holds only what the array's contents borrow.
 */
export function walkFor(source: string, stmt: ForStatement, flow: Flow, walk: LoopWalk): Walked {
  // A temporary array ends with its loop, so a part it is taken from leaves it behind.
  const temporary = isTemporary(stmt.iterable);
  return walk.expr(source, stmt.iterable, flow, temporary).andThen((contents) => {
    const root = rootName(stmt.iterable);
    const borrowed: Walked = root === undefined
      ? ok(contents)
      : walkRef(source, { kind: ExprKind.Ref, name: root, indexes: [], writable: false }, contents, walk.expr);
    return borrowed.andThen((borrowedValue) => {
      const holder = borrowedValue.next;
      const borrowing: Flow = { ...withHolder(borrowedValue, holder, LOOP_BORROWER, borrowedValue.result), next: holder + 1 };

      return walk.kindOf(source, stmt.iterable, flow).andThen((iterated) => {
        const elementKind = arrayOf(iterated)?.element;
        const elementLoans = loansOfKind(elementKind, contents.result);

        const run = (entry: Flow): Walked => {
          const bound = declare(entry, stmt.name, elementKind, elementLoans);
          return walk.statements(source, stmt.body, asViews(bound, [stmt.name])).andThen((inner) => {
            const used = withEvent(withResult(withContinues(bound, inner), NO_LOANS), { kind: EventKind.Use, id: holder });
            return walk.close(source, entry, used);
          });
        };

        return withLoopExits(borrowing, (start) => untilSettled(start, run, start.next)).andThen((looped) => (temporary ? endValues(source, looped, reachableFamilies(iterated)) : ok(looped)).andThen((ended) => walk.close(source, flow, withResult(ended, NO_LOANS))));
      });
    });
  });
}
