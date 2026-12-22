// A return at run time leaves the fn that holds it, from inside any blocks and operands: it stores its value in the fn call's slot, then
// gives RETURNING as its error. Each block on the way drops what it owns, and the fn call takes the slot's value. The statement itself is
// run in yield/run-return.ts.
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import type { ReturnSlot } from "../scope.ts";
import type { Value } from "../types/operate.ts";

/** The error that a return gives to leave its fn. It is not a failure: the fn call takes the value from its slot. */
export const RETURNING: InterpretTuffError = interpretError(
  InterpretTuffReason.MalformedExpression,
  FILES.evaluate,
  "",
  "a return is leaving the function that holds it",
  "this is not a failure: a return ends its function with its value, and the call of that function takes the value.",
  "no fix is needed. A return outside a function is rejected before the program runs.",
);

/** The value of a fn body: its final value, or the value that a return left in the slot when the body returned. */
export function bodyValue(body: Result<Value, InterpretTuffError>, slot: ReturnSlot): Result<Value, InterpretTuffError> {
  if (body.ok || body.error !== RETURNING || slot.value === undefined) return body;

  return ok(slot.value);
}
