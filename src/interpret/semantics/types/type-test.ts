import { TypeKind, type TypeExpr } from "../../syntax/ast.ts";
import { isTyped, literalKind, inRange, ValueKind, type Value } from "./operate.ts";

/**
 * Whether a value has the type named after "is". A suffixed value has only its own sized
 * type. A plain number has a sized type whose range holds it. An array has an array type
 * of the same length whose elements each have the element type. Anything else has no match.
 */
export function matchesType(value: Value, type: TypeExpr): boolean {
  if (type.kind === TypeKind.Sized) {
    if (!isTyped(value)) return false;

    const kind = literalKind(type.suffix);
    if (value.kind === kind) return true;

    return value.kind === ValueKind.Number && inRange(kind, value.value);
  }
  if (isTyped(value)) return false;

  return (
    BigInt(value.elements.length) === type.length &&
    value.elements.every((element) => matchesType(element, type.element))
  );
}
