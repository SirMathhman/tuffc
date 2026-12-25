// The signal of a return at run time, which every module that must clean up on the way out tells apart from a failure.
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";

/** The error that a return gives to leave its fn. It is not a failure: the fn call takes the value from its slot. */
export const RETURNING: InterpretTuffError = interpretError(
  InterpretTuffReason.MalformedExpression,
  FILES.evaluate,
  "",
  "a return is leaving the function that holds it",
  "this is not a failure: a return ends its function with its value, and the call of that function takes the value.",
  "no fix is needed. A return outside a function is rejected before the program runs.",
);

/** The error that a break gives to leave its loop. It is not a failure: the loop takes it, and carries on after itself. */
export const BREAKING: InterpretTuffError = interpretError(
  InterpretTuffReason.MalformedExpression,
  FILES.evaluate,
  "",
  "a break is leaving the loop that holds it",
  "this is not a failure: a break ends its loop, and the statements after the loop run.",
  "no fix is needed. A break outside a loop is rejected before the program runs.",
);

/** Whether the error is a return or a break on its way out, so what it passes through drops what it owns. */
export function isLeaving(failure: InterpretTuffError): boolean {
  return failure === RETURNING || failure === BREAKING;
}
