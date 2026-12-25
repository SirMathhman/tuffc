import { emitProgram } from "../../../main/ts/compile/js/emit.ts";
import type { TypeTable } from "../../../main/ts/core/semantics/state/query.ts";
import { frontEnd } from "../../../main/ts/interpret/front-end.ts";
import { outcomeOf } from "../outcome.ts";

/** Whether the compiler declines a program that the front end accepts. */
export function declined(source: string): boolean {
  const types: TypeTable = new Map();
  const tree = outcomeOf(frontEnd(source, [], undefined, types));

  return tree.ok && !outcomeOf(emitProgram(tree.value, types)).ok;
}
