// Where the functions are in a signature that crosses to a host. A replay reads this to know which values are functions, whose
// calls it must record, and which are data that it compares.
import { isFnKind, ValueKind, type Kind } from "../../types/base/kinds.ts";

/** A function that crosses: the shape of each of its parameters and of its result. */
export interface FnShape {
  readonly params: readonly Shape[];
  readonly result: Shape;
}

/** What crosses that is neither a function nor data: Void, whose value says nothing. */
export enum Unit {
  Void = "void",
}

/** What crosses at one place: a function, Void, or data, which is undefined. */
export type Shape = FnShape | Unit | undefined;

/** The shape of a value of the kind. */
export function shapeOf(kind: Kind | undefined): Shape {
  if (kind === ValueKind.Void) return Unit.Void;
  if (kind === undefined || typeof kind === "string" || !isFnKind(kind)) return undefined;

  return fnShape(kind.params, kind.result);
}

/** The shape of a function with these parameters and the result of the kind. */
export function fnShape(params: readonly (Kind | undefined)[], result: Kind | undefined): FnShape {
  return { params: params.map(shapeOf), result: shapeOf(result) };
}

/** The shape of the extern fn whose host function is about to be called, by that function. */
export const signatures = new WeakMap<object, FnShape>();
