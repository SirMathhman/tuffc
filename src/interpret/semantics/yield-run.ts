// Runs a yield: it sets the value that the block holding it leaves with, and the statements after it stop (see drop/run-block.ts).
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { YieldStatement } from "../syntax/ast.ts";
import type { EvaluateExpr } from "./arrays/evaluate-array.ts";
import { sizedValue } from "./matching/joined.ts";
import type { Scope } from "./scope.ts";

/** The error for a yield that ran with no block to leave, which the checker rejects before the run. */
function unreachableYield(source: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.evaluate,
    echoInput(source),
    `"yield" ran outside a braced block, so there is no block to leave`,
    "a yield leaves the braced block that holds it, and the checker rejects a yield in no block before the run.",
    "put the yield inside braces that end in a value, such as let x = { yield 1; 0 };.",
  );
}

/** Runs a yield in a scope: its value, given the type the block gives it, is set on the block's exit. */
export function runYield(source: string, stmt: YieldStatement, scope: Scope, evaluate: EvaluateExpr): Result<Scope, InterpretTuffError> {
  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  const sized = sizedValue(source, stmt.value, value);
  if (!sized.ok) return sized;

  const exit = scope.exit;
  if (exit === undefined) return err(unreachableYield(source));

  exit.value = sized.value;
  exit.source = stmt.value;
  return ok(scope);
}
