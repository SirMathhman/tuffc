// A plain-number let takes the sized type of the sized values assigned to it, found by the checker. The record is kept per
// let, so a shadowing name is a declaration of its own, and the checker and the run both read the same type for it.
import type { LetStatement } from "../syntax/ast.ts";
import { isSizedKind, ValueKind, type Kind } from "./types/kinds.ts";

/** The sized kind each plain-number let takes. Keyed by the let statement, which is unique to one parse of the source. */
const adopted = new WeakMap<LetStatement, ValueKind>();

/** How many lets have taken a kind so far. The checker runs again while this grows, so each let is known before it is used. */
let recorded = 0;

/** The kind a plain-number let takes, or undefined when no sized value has been assigned to it. */
export function adoptedKind(stmt: LetStatement): ValueKind | undefined {
  return adopted.get(stmt);
}

/**
 * Records that the let takes kind. Returns the kind the let already took when that is another kind, so the caller reports the
 * two assignments that disagree. Returns undefined when the let took kind, now or before.
 */
export function recordAdoption(stmt: LetStatement, kind: ValueKind): ValueKind | undefined {
  const previous = adopted.get(stmt);
  if (previous === undefined) {
    adopted.set(stmt, kind);
    recorded += 1;
    return undefined;
  }

  return previous === kind ? undefined : previous;
}

/** The number of lets that have taken a kind so far. */
export function adoptionCount(): number {
  return recorded;
}

/** The sized kind a value of this kind gives a plain number, or undefined when it gives none. */
export function sizedKindOf(kind: Kind | undefined): ValueKind | undefined {
  return typeof kind === "string" && isSizedKind(kind) ? kind : undefined;
}
