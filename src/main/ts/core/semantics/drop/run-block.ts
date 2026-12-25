// Runs a block: its statements in order, then its result. A struct value that a let gives a drop is dropped once, after
// the last statement or the result that refers to its name, unless a move has taken the value out of the name. A yield
// leaves the block early, and every value the block still owns is dropped then.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { StatementKind, type Expr, type Statement } from "../../syntax/base/ast.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { type Binding, type Scope } from "../state/scope.ts";
import type { BlockEnd, Completion } from "./completion.ts";
import type { Value } from "../types/base/operate.ts";
import { declaredNames, lastUse } from "./last-use.ts";
import { invokeDrop, type RunFunction } from "./owner.ts";
import { isLeaving } from "../types/exit-signals.ts";
import { type Turn, done, eachResult, goOn, loopResults } from "../../diagnostics/result-loops.ts";

/** Runs one statement in a scope, which evaluate.ts gives: it carries on in a scope, or yields. */
export type RunStatement = (source: string, stmt: Statement, scope: Scope) => Result<Completion, InterpretTuffError>;

/** What a block needs from the evaluator: its statements, its expressions, and the run of a fn body. */
export interface BlockRunner {
  readonly statement: RunStatement;
  readonly evaluate: EvaluateExpr;
  readonly call: RunFunction;
}

/** A binding that owns a struct value, and the position of the statement after which it is dropped. */
interface PendingDrop {
  readonly binding: Binding;
  readonly last: number;
}

/**
 * Runs the statements, then the result, in a scope that the caller made. A block without a result passes a void result.
 * A yield in the statements ends the block with its value, and the block drops what it still owns.
 */
export function runBlock(source: string, statements: readonly Statement[], result: Expr, scope: Scope, runner: BlockRunner): Result<BlockEnd, InterpretTuffError> {
  const pending: PendingDrop[] = [];
  let current = scope;
  const finish = (): Result<BlockEnd, InterpretTuffError> => runner.evaluate(source, result, current).match<Result<BlockEnd, InterpretTuffError>>(
    (value) => dropDue(source, pending, statements.length, runner).map(() => ({ yielded: false, value })),
    (error) => leave(source, pending, error, runner),
  );

  return loopResults<number, BlockEnd, InterpretTuffError>(0, (index) => {
    const stmt = statements[index];
    if (stmt === undefined) return finish().map((end) => done(end));

    return runner.statement(source, stmt, current).match<Result<Turn<number, BlockEnd>, InterpretTuffError>>(
      (next) => {
        if (next.yielded) return yieldOut(source, pending, next.value, runner).map((end) => done(end));

        current = next.scope;
        for (const name of declaredNames(stmt)) {
          const binding = current.bindings.get(name);
          if (binding?.owner !== undefined) pending.push({ binding, last: lastUse(name, statements, index, result) });
        }

        return dropDue(source, pending, index, runner).map(() => goOn(index + 1));
      },
      (error) => leave(source, pending, error, runner),
    );
  });
}

/**
 * Leaves a block at a yield with the value the yield gave. Every value the block still owns is dropped, last declared first,
 * since the block ends here and no later statement of it runs.
 */
function yieldOut(source: string, pending: PendingDrop[], value: Value, runner: BlockRunner): Result<BlockEnd, InterpretTuffError> {
  return dropAll(source, pending, runner).map(() => ({ yielded: true, value }));
}

/** Drops every value the block still owns, last declared first, since the block is left and no later statement of it runs. */
function dropAll(source: string, pending: PendingDrop[], runner: BlockRunner): Result<void, InterpretTuffError> {
  return eachResult([...pending].reverse(), (due) => {
    pending.splice(pending.indexOf(due), 1);
    return invokeDrop(source, due.binding, runner.evaluate, runner.call);
  });
}

/** Leaves a block with an error. A return leaves every block it is in, so each block drops what it owns on the way; other errors pass on as they are. */
function leave(source: string, pending: PendingDrop[], failure: InterpretTuffError, runner: BlockRunner): Result<never, InterpretTuffError> {
  if (!isLeaving(failure)) return err(failure);

  return dropAll(source, pending, runner).andThen(() => err(failure));
}

/** Drops, last declared first, each value whose last use is at this position. */
function dropDue(source: string, pending: PendingDrop[], position: number, runner: BlockRunner): Result<void, InterpretTuffError> {
  return eachResult(pending.filter((due) => due.last === position).reverse(), (due) => {
    pending.splice(pending.indexOf(due), 1);
    return invokeDrop(source, due.binding, runner.evaluate, runner.call);
  });
}
