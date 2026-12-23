// How a statement completes: carried on to the statements after it in its scope, or yielded with a value. A yield ends every
// statement and loop between it and the braced block that holds it, and that block leaves with the value (see drop/run-block.ts).
import type { Scope } from "../state/scope.ts";
import type { Value } from "../types/base/operate.ts";

/** A statement that completed, so the statements after it run in its scope. */
export interface CarriedOn {
  readonly yielded: false;
  readonly scope: Scope;
}

/** A statement that yielded: the block that holds it leaves with the value. */
export interface Yielded {
  readonly yielded: true;
  readonly value: Value;
}

export type Completion = CarriedOn | Yielded;

/** How a block ended: with its final value, or by a yield that left it with a value. */
export interface BlockEnd {
  readonly yielded: boolean;
  readonly value: Value;
}

/** The completion of a statement that ran to its end in scope. */
export function carryOn(scope: Scope): Completion {
  return { yielded: false, scope };
}

/** The completion of a statement inside a block that ended: a yield that left the block carries on to the statements that hold it. */
export function completionOf(end: BlockEnd, scope: Scope): Completion {
  return end.yielded ? { yielded: true, value: end.value } : carryOn(scope);
}
