// Where the functions are in a signature that crosses to a host. A replay reads this to know which values are functions, whose
// calls it must record, and which are data that it compares.
import { isFnKind, ValueKind, type Kind } from "../../types/base/kinds.ts";
import { Unit, type FnShape, type Shape } from "../../state/boundary.ts";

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
