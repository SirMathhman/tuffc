// Whether one refinement implies another: every value of the base type that satisfies the first satisfies the second. Each
// refinement is a range of the base type with at most one value taken out, so the check compares ranges and that value.
import type { Refinement } from "../../../syntax/base/ast.ts";
import { Relation } from "../../../syntax/base/ast.ts";
import { RANGES, literalKind } from "../base/kinds.ts";

/** The values a refinement keeps: the range from lo to hi, inside the base type, without the value hole, when one is set. */
export interface Span {
  readonly lo: bigint;
  readonly hi: bigint;
  readonly hole?: bigint;
}

function rawSpan(refinement: Refinement, min: bigint, max: bigint): Span {
  const bound = refinement.value;
  if (refinement.relation === Relation.Equal) return { lo: bound, hi: bound };
  if (refinement.relation === Relation.NotEqual) return { lo: min, hi: max, hole: bound };
  if (refinement.relation === Relation.Less) return { lo: min, hi: bound - 1n };
  if (refinement.relation === Relation.LessEqual) return { lo: min, hi: bound };
  if (refinement.relation === Relation.Greater) return { lo: bound + 1n, hi: max };

  return { lo: bound, hi: max };
}

/** The span with a hole at an end of the range taken off the range, so that a range of the base type alone describes it. */
export function spanOf(refinement: Refinement, min: bigint, max: bigint): Span {
  const span = rawSpan(refinement, min, max);
  if (span.hole === undefined) return span;
  if (span.hole === span.lo) return { lo: span.lo + 1n, hi: span.hi };
  if (span.hole === span.hi) return { lo: span.lo, hi: span.hi - 1n };

  return span;
}

/** Whether every value of the base type that the given refinement keeps is one the wanted refinement keeps too. */
export function impliesRefinement(given: Refinement, wanted: Refinement, suffix: string): boolean {
  const range = RANGES.get(literalKind(suffix));
  if (range === undefined) return false;

  const [min, max] = range;
  const held = spanOf(given, min, max);
  const need = spanOf(wanted, min, max);
  if (held.lo > held.hi) return true;
  if (need.lo > held.lo || need.hi < held.hi) return false;
  if (need.hole === undefined) return true;

  // The value that the wanted refinement takes out must be out of the given one too.
  return held.hole === need.hole || need.hole < held.lo || need.hole > held.hi;
}
