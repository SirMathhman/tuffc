// Runs a return: its value, given the type the fn gives it, is stored for the fn call, and the statement leaves the fn with RETURNING.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError } from "../../../diagnostics/diagnostic.ts";
import { err, type Result } from "../../../diagnostics/result.ts";
import type { ReturnStatement } from "../../syntax/ast.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { RETURNING } from "../types/returning.ts";
import { sizedValue } from "../matching/joined.ts";
import type { Scope } from "../scope.ts";

/** Runs "return EXPR;": the value is stored in the slot of the fn call, and the statement gives RETURNING. */
export function runReturn(source: string, stmt: ReturnStatement, scope: Scope, evaluate: EvaluateExpr): Result<never, InterpretTuffError> {
  const slot = scope.returns;
  if (slot === undefined) {
    return err(
      interpretError(
        InterpretTuffReason.MalformedExpression,
        FILES.evaluate,
        echoInput(source),
        `"return" is not inside a function`,
        "a return leaves the function that holds it, and this return is in no function body.",
        "move the return inside a function, such as fn get() => { return 1; 0 }, or remove it.",
      ),
    );
  }

  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  const sized = sizedValue(source, stmt.value, value);
  if (!sized.ok) return sized;

  slot.value = sized.value;
  return err(RETURNING);
}
