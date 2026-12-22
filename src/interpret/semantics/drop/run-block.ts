// Runs a block: its statements in order, then its result. A struct value that a let gives a drop is dropped once, after
// the last statement or the result that refers to its name, unless a move has taken the value out of the name.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { StatementKind, type Expr, type Statement } from "../../syntax/ast.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { spendStep, type Binding, type Scope } from "../scope.ts";
import type { Value } from "../types/operate.ts";
import { lastUse, refers } from "./last-use.ts";
import { invokeDrop, type RunFunction } from "./owner.ts";

/** Runs one statement in a scope, which evaluate.ts gives. */
export type RunStatement = (source: string, stmt: Statement, scope: Scope) => Result<Scope, InterpretTuffError>;

/** What a block needs from the evaluator: its statements, its expressions, and the run of a fn body. */
export interface BlockRunner {
  readonly statement: RunStatement;
  readonly evaluate: EvaluateExpr;
  readonly call: RunFunction;
}

/** A binding that owns a struct value, and the position of the statement after which it is dropped. */
interface PendingDrop {
  readonly name: string;
  readonly binding: Binding;
  readonly last: number;
}

/** Runs the statements, then the result, in a scope that the caller made. A block without a result passes a void result. */
export function runBlock(source: string, statements: readonly Statement[], result: Expr, scope: Scope, runner: BlockRunner): Result<Value, InterpretTuffError> {
  const pending: PendingDrop[] = [];
  let current = scope;
  for (const [index, stmt] of statements.entries()) {
    const spent = spendStep(source, current);
    if (spent !== undefined) return err(spent);

    const next = runner.statement(source, stmt, current);
    if (!next.ok) return next;

    current = next.value;
    const exit = current.exit;
    if (exit?.value !== undefined) return yieldOut(source, pending, exit.source, exit.value, runner);

    const binding = stmt.kind === StatementKind.Let ? current.bindings.get(stmt.name) : undefined;
    if (stmt.kind === StatementKind.Let && binding?.owner !== undefined) pending.push({ name: stmt.name, binding, last: lastUse(stmt.name, statements, index, result) });

    const dropped = dropDue(source, pending, index, runner);
    if (!dropped.ok) return dropped;
  }

  const value = runner.evaluate(source, result, current);
  if (!value.ok) return value;

  const dropped = dropDue(source, pending, statements.length, runner);
  if (!dropped.ok) return dropped;

  return value;
}

/**
 * Leaves a block at a yield, with the value the yield set. The values the block holds are dropped, last declared first, except
 * those that the yielded value refers to, which the caller still reads.
 */
function yieldOut(source: string, pending: PendingDrop[], from: Expr | undefined, value: Value, runner: BlockRunner): Result<Value, InterpretTuffError> {
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    const due = pending[index];
    if (due === undefined || (from !== undefined && refers(from, due.name))) continue;

    pending.splice(index, 1);
    const dropped = invokeDrop(source, due.binding, runner.evaluate, runner.call);
    if (!dropped.ok) return dropped;
  }

  return ok(value);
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
