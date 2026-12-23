// Which owners a value borrows, and which kinds of value can borrow at all.
import { isArrayKind, isFnKind, isParamKind, isRefKind, isScalarKind, isStructKind, type Kind } from "../../types/base/kinds.ts";
import { FnMode } from "../../../syntax/nodes/ast-kinds.ts";
import { kindOfType } from "../../types/type-test.ts";

/** The owners a value borrows: each owner's binding id, and whether it is borrowed with &mut. */
export type Loans = ReadonlyMap<number, boolean>;

export const NO_LOANS: Loans = new Map<number, boolean>();

export function unionLoans(all: readonly Loans[]): Loans {
  const joined = new Map<number, boolean>();
  for (const loans of all) {
    for (const [owner, writable] of loans) joined.set(owner, writable || (joined.get(owner) ?? false));
  }

  return joined;
}

/** The kinds that a value of this kind contains: an array's element, or a struct's fields. */
function partKinds(kind: Kind): readonly Kind[] {
  if (isArrayKind(kind)) return [kind.element];
  if (isStructKind(kind)) return kind.struct.fields.map((field) => kindOfType(field.type));

  return [];
}

/** Whether a value of this kind can hold a reference. An unknown kind is taken to hold one. */
export function holdsRef(kind: Kind | undefined): boolean {
  if (kind === undefined || isParamKind(kind)) return true;
  if (isScalarKind(kind)) return false;
  // A function value may keep loans on the names it sees from outside, as a closure does.
  if (isFnKind(kind)) return true;

  return isRefKind(kind) || partKinds(kind).some(holdsRef);
}

/** Whether a value of this kind can hold a &mut reference. An unknown kind is taken to hold one. */
export function holdsMutRef(kind: Kind | undefined): boolean {
  if (kind === undefined || isParamKind(kind)) return true;
  if (isScalarKind(kind)) return false;
  if (isRefKind(kind)) return kind.writable || holdsMutRef(kind.referent);
  if (isFnKind(kind)) return kind.mode !== FnMode.Fn;

  return partKinds(kind).some(holdsMutRef);
}

/** The loans a value of this kind keeps: none when it cannot hold a reference, since it was copied. */
export function loansOfKind(kind: Kind | undefined, loans: Loans): Loans {
  return holdsRef(kind) ? loans : NO_LOANS;
}

/**
 * The owner that stands for what a parameter's references point to, which the caller owns.
 * It is negative, so it is never an owner declared inside the function.
 */
export function externalOwner(param: number): number {
  return -(param + 1);
}

/** The parameter id that an external owner stands for. */
export function paramOfExternal(owner: number): number {
  return -owner - 1;
}
