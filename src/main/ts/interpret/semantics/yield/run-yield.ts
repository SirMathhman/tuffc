// Runs a yield: its value, given the type the block gives it, is what the block holding it leaves with.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import type { YieldStatement } from "../../syntax/ast.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import type { Completion } from "../drop/completion.ts";
import { sizedValue } from "../matching/joined.ts";
import type { Scope } from "../scope.ts";

/** Runs a yield in a scope, and gives the completion that leaves the block which holds it. */
export function runYield(source: string, stmt: YieldStatement, scope: Scope, evaluate: EvaluateExpr): Result<Completion, InterpretTuffError> {
  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  const sized = sizedValue(source, stmt.value, value);
  if (!sized.ok) return sized;

  return ok({ yielded: true, value: sized.value });
}
