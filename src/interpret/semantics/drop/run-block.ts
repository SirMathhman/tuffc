// Runs a block: its statements in order, then its result. A struct value that a let gives a drop is dropped once, after
// the last statement or the result that refers to its name, unless a move has taken the value out of the name. A yield
// leaves the block early, and every value the block still owns is dropped then.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { StatementKind, type Expr, type Statement } from "../../syntax/ast.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { spendStep, type Binding, type Scope } from "../scope.ts";
import type { BlockEnd, Completion } from "./completion.ts";
import type { Value } from "../types/operate.ts";
import { lastUse } from "./last-use.ts";
import { invokeDrop, type RunFunction } from "./owner.ts";
import { RETURNING } from "../returns.ts";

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
  for (const [index, stmt] of statements.entries()) {
    const spent = spendStep(source, current);
    if (spent !== undefined) return err(spent);

    const next = runner.statement(source, stmt, current);
    if (!next.ok) return leave(source, pending, next.error, runner);
    if (next.value.yielded) return yieldOut(source, pending, next.value.value, runner);

    current = next.value.scope;
    const binding = stmt.kind === StatementKind.Let ? current.bindings.get(stmt.name) : undefined;
    if (stmt.kind === StatementKind.Let && binding?.owner !== undefined) pending.push({ binding, last: lastUse(stmt.name, statements, index, result) });

    const dropped = dropDue(source, pending, index, runner);
    if (!dropped.ok) return dropped;
  }

  const value = runner.evaluate(source, result, current);
  if (!value.ok) return leave(source, pending, value.error, runner);

  const dropped = dropDue(source, pending, statements.length, runner);
  if (!dropped.ok) return dropped;

  return ok({ yielded: false, value: value.value });
}

/**
 * Leaves a block at a yield with the value the yield gave. Every value the block still owns is dropped, last declared first,
 * since the block ends here and no later statement of it runs.
 */
function yieldOut(source: string, pending: PendingDrop[], value: Value, runner: BlockRunner): Result<BlockEnd, InterpretTuffError> {
  const dropped = dropAll(source, pending, runner);
  if (!dropped.ok) return dropped;

  return ok({ yielded: true, value });
}

/** Drops every value the block still owns, last declared first, since the block is left and no later statement of it runs. */
function dropAll(source: string, pending: PendingDrop[], runner: BlockRunner): Result<undefined, InterpretTuffError> {
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    const due = pending[index];
    if (due === undefined) continue;

    pending.splice(index, 1);
    const dropped = invokeDrop(source, due.binding, runner.evaluate, runner.call);
    if (!dropped.ok) return dropped;
  }

  return ok(undefined);
}

/** Leaves a block with an error. A return leaves every block it is in, so each block drops what it owns on the way; other errors pass on as they are. */
function leave(source: string, pending: PendingDrop[], failure: InterpretTuffError, runner: BlockRunner): Result<never, InterpretTuffError> {
  if (failure !== RETURNING) return err(failure);

  const dropped = dropAll(source, pending, runner);
  if (!dropped.ok) return dropped;

  return err(failure);
}

/** Drops, last declared first, each value whose last use is at this position. */
function dropDue(source: string, pending: PendingDrop[], position: number, runner: BlockRunner): Result<undefined, InterpretTuffError> {
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    const due = pending[index];
    if (due === undefined || due.last !== position) continue;

    pending.splice(index, 1);
    const dropped = invokeDrop(source, due.binding, runner.evaluate, runner.call);
    if (!dropped.ok) return dropped;
  }

  return ok(undefined);
}
