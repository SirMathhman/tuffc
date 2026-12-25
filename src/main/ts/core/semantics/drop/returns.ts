// A return at run time leaves the fn that holds it, from inside any blocks and operands: it stores its value in the fn call's slot, then
// gives RETURNING, of types/exit-signals.ts, as its error. Each block on the way drops what it owns, and the fn call takes the slot's value. The statement itself is
// run in yield/run-return.ts.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import type { ReturnSlot } from "../state/scope.ts";
import type { Value } from "../types/base/operate.ts";
import { RETURNING } from "../types/exit-signals.ts";

/** The value of a fn body: its final value, or the value that a return left in the slot when the body returned. */
export function bodyValue(body: Result<Value, InterpretTuffError>, slot: ReturnSlot): Result<Value, InterpretTuffError> {
  return body.match(() => body, (error) => (error !== RETURNING || slot.value === undefined ? body : ok(slot.value)));
}
