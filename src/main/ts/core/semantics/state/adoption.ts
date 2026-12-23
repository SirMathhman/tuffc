// A plain-number let takes the sized type of the sized values assigned to it, found by the checker. The record is kept per
// let, so a shadowing name is a declaration of its own, and the checker and the run both read the same type for it.
import type { LetStatement } from "../../syntax/base/ast.ts";
import { isQuery } from "./query.ts";
import { isIntParam, isSizedKind, sameKind, ValueKind, type Kind, type ParamKind } from "../types/base/kinds.ts";

/**
 * What a plain-number let may take: a sized integer type, or a type parameter bounded by Int, which a call gives a sized integer type.
 * A let that takes a parameter is resolved at run time, with the type arguments of the call.
 */
export type Adopted = ValueKind | ParamKind;

/** The type each plain-number let takes. Keyed by the let statement, which is unique to one parse of the source. */
const adopted = new WeakMap<LetStatement, Adopted>();

/** How many lets have taken a type so far. The checker runs again while this grows, so each let is known before it is used. */
let recorded = 0;

/** How many assignments have given a let a sized type other than the one it took. Such a conflict is an error in every pass. */
let conflicts = 0;

/** The type a plain-number let takes, or undefined when no sized value has been assigned to it. */
export function adoptedKind(stmt: LetStatement): Adopted | undefined {
  return adopted.get(stmt);
}

/**
 * Records that the let takes kind. Returns the type the let already took when that is another type, so the caller reports the
 * two assignments that disagree. Returns undefined when the let takes kind, now or before.
 */
export function recordAdoption(stmt: LetStatement, kind: Adopted): Adopted | undefined {
  if (isQuery()) return undefined;

  const previous = adopted.get(stmt);
  if (previous === undefined) {
    adopted.set(stmt, kind);
    recorded += 1;
    return undefined;
  }

  if (sameKind(previous, kind)) return undefined;

  conflicts += 1;
  return previous;
}

/** The number of lets that have taken a type so far. */
export function adoptionCount(): number {
  return recorded;
}

/** The number of conflicting assignments so far. */
export function adoptionConflicts(): number {
  return conflicts;
}

/** The type a value of this kind gives a plain number, or undefined when it gives none. */
export function adoptableKind(kind: Kind | undefined): Adopted | undefined {
  if (typeof kind === "string" && isSizedKind(kind)) return kind;

  return isIntParam(kind) ? kind : undefined;
}
