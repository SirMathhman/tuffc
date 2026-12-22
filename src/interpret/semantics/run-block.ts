// Runs a block: its statements in order, then its result. A struct value that a let gives a drop is dropped once, after
// the last statement or the result that refers to its name, unless a move has taken the value out of the name.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { StatementKind, type Expr, type Statement } from "../syntax/ast.ts";
import type { EvaluateExpr } from "./arrays/evaluate-array.ts";
import { invokeDrop } from "./calls/evaluate-call.ts";
import { spendStep, type Binding, type Scope } from "./scope.ts";
import type { Value } from "./types/operate.ts";
import { lastUse } from "./writes.ts";

/** Runs one statement in a scope, which evaluate.ts gives. */
export type RunStatement = (source: string, stmt: Statement, scope: Scope) => Result<Scope, InterpretTuffError>;

/** A binding that owns a struct value, and the position of the statement after which it is dropped. */
interface PendingDrop {
  readonly binding: Binding;
  readonly last: number;
}

/**
 * Runs the statements, then the result, in a scope that the caller made. A statement that is not a let, or a block without
 * a result, passes a void result.
 */
export function runBlock(
  source: string,
  statements: readonly Statement[],
  result: Expr,
  scope: Scope,
  run: RunStatement,
  evaluate: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  const pending: PendingDrop[] = [];
  let current = scope;
  for (const [index, stmt] of statements.entries()) {
    const spent = spendStep(source, current);
    if (spent !== undefined) return err(spent);

    const next = run(source, stmt, current);
    if (!next.ok) return next;

    current = next.value;
    const binding = stmt.kind === StatementKind.Let ? current.bindings.get(stmt.name) : undefined;
    if (stmt.kind === StatementKind.Let && binding?.owner !== undefined) pending.push({ binding, last: lastUse(stmt.name, statements, index, result) });

    const dropped = dropDue(source, pending, index, evaluate);
    if (!dropped.ok) return dropped;
  }

  const value = evaluate(source, result, current);
  if (!value.ok) return value;

  const dropped = dropDue(source, pending, statements.length, evaluate);
  if (!dropped.ok) return dropped;

  return value;
}

/** Drops, last declared first, each value whose last use is at this position. */
function dropDue(source: string, pending: PendingDrop[], position: number, evaluate: EvaluateExpr): Result<undefined, InterpretTuffError> {
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    const due = pending[index];
    if (due === undefined || due.last !== position) continue;

    pending.splice(index, 1);
    const dropped = invokeDrop(source, due.binding, evaluate);
    if (!dropped.ok) return dropped;
  }

  return ok(undefined);
}
