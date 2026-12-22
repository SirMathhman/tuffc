import { err, ok, type Result } from "../../../diagnostics/result.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { TypeKind, type TypeExpr } from "../../syntax/ast.ts";
import { isTyped, literalKind, inRange, ValueKind, type Kind, type Value } from "./operate.ts";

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

/** The kind of a declared type. An array type keeps its length. */
export function kindOfType(type: TypeExpr): Kind {
  if (type.kind === TypeKind.Sized) return literalKind(type.suffix);

  return { element: kindOfType(type.element), length: Number(type.length) };
}

/** The name of a declared type for a message, such as U8 or [I32; 2]. */
export function typeName(type: TypeExpr): string {
  if (type.kind === TypeKind.Sized) return type.suffix;

  return `[${typeName(type.element)}; ${type.length}]`;
}

/** The value with each number given the declared sized type. The caller has checked that it matches. */
function retag(value: Value, type: TypeExpr): Value {
  if (type.kind === TypeKind.Sized) {
    return isTyped(value) ? { kind: literalKind(type.suffix), value: value.value } : value;
  }
  if (isTyped(value)) return value;

  return {
    kind: { element: kindOfType(type.element) },
    elements: value.elements.map((element) => retag(element, type.element)),
  };
}

/**
 * The value an annotated let stores. It must match the declared type, and a plain number
 * takes a sized type when its value fits. Otherwise the let is an error.
 */
export function annotate(source: string, type: TypeExpr, value: Value): Result<Value, InterpretTuffError> {
  if (matchesType(value, type)) return ok(retag(value, type));

  if (isTyped(value) && value.kind === ValueKind.Number && type.kind === TypeKind.Sized) {
    return err(
      interpretError(
        InterpretTuffReason.Overflow,
        FILES.evaluate,
        echoInput(source),
        `${value.value} is outside the range of ${type.suffix}`,
        `write a value that fits ${type.suffix}, or annotate the let with a type that holds it.`,
      ),
    );
  }

  return err(
    interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.evaluate,
      echoInput(source),
      `the value does not have the annotated type ${typeName(type)}`,
      `give the value the type ${typeName(type)}, or change the annotation to match the value.`,
    ),
  );
}
