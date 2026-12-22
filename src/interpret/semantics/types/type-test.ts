import { err, ok, type Result } from "../../../diagnostics/result.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { ExprKind, TypeKind, type Expr, type TypeExpr } from "../../syntax/ast.ts";
import { isArrayKind, isRefKind, isStructKind, literalKind, inRange, ValueKind, type Kind } from "./kinds.ts";
import { fitKind, isElements, isRefValue, isTyped, type MutableCell, type Value } from "./operate.ts";

/**
 * Whether a value has the type named after "is". A suffixed value has only its own sized
 * type. A plain number has a sized type whose range holds it. A boolean has Bool. An array has
 * an array type of the same length whose elements each have the element type. A reference has a
 * reference type when what it points to has exactly the referent type, and a &mut reference also
 * has the & type. Anything else has no match.
 */
export function matchesType(value: Value, type: TypeExpr): boolean {
  if (type.kind === TypeKind.Bool) return isTyped(value) && value.kind === ValueKind.Boolean;
  if (type.kind === TypeKind.Sized) {
    if (!isTyped(value)) return false;

    const kind = literalKind(type.suffix);
    if (value.kind === kind) return true;

    return value.kind === ValueKind.Number && inRange(kind, value.value);
  }
  if (type.kind === TypeKind.Struct) return isElements(value) && isStructKind(value.kind) && value.kind.struct.id === type.id;
  if (type.kind === TypeKind.Ref) {
    return isRefValue(value) && (!type.writable || value.kind.writable) && holdsType(value.target, type.referent, type.writable);
  }
  if (!isElements(value) || !isArrayKind(value.kind)) return false;

  return (
    BigInt(value.elements.length) === type.length &&
    value.elements.every((element) => matchesType(element, type.element))
  );
}

/**
 * Whether a cell that a reference points to has exactly the type: a plain number does not take a
 * sized type, since a write through the reference would change the cell. Behind a &mut, the
 * mutability of inner references must match too.
 */
function holdsType(cell: MutableCell, type: TypeExpr, invariant: boolean): boolean {
  if (type.kind === TypeKind.Bool) return cell.kind === ValueKind.Boolean;
  if (type.kind === TypeKind.Sized) return cell.kind === literalKind(type.suffix);
  if (type.kind === TypeKind.Struct) return "elements" in cell && isStructKind(cell.kind) && cell.kind.struct.id === type.id;
  if (type.kind === TypeKind.Ref) {
    if (!("target" in cell)) return false;

    const fits = invariant ? cell.kind.writable === type.writable : !type.writable || cell.kind.writable;
    return fits && holdsType(cell.target, type.referent, invariant || type.writable);
  }

  return (
    "elements" in cell &&
    isArrayKind(cell.kind) &&
    BigInt(cell.elements.length) === type.length &&
    cell.elements.every((element) => holdsType(element, type.element, invariant))
  );
}

/** The kind of a declared type. An array type keeps its length. */
export function kindOfType(type: TypeExpr): Kind {
  if (type.kind === TypeKind.Bool) return ValueKind.Boolean;
  if (type.kind === TypeKind.Sized) return literalKind(type.suffix);
  if (type.kind === TypeKind.Struct) return { struct: type };
  if (type.kind === TypeKind.Ref) return { referent: kindOfType(type.referent), writable: type.writable };

  return { element: kindOfType(type.element), length: Number(type.length) };
}

/** The name of a declared type for a message, such as U8, Bool or [I32; 2]. */
export function typeName(type: TypeExpr): string {
  if (type.kind === TypeKind.Bool) return "Bool";
  if (type.kind === TypeKind.Sized) return type.suffix;
  if (type.kind === TypeKind.Struct) return type.name;
  if (type.kind === TypeKind.Ref) return `${type.writable ? "&mut " : "&"}${typeName(type.referent)}`;

  return `[${typeName(type.element)}; ${type.length}]`;
}

/** The value with each number given the declared sized type. The caller has checked that it matches. */
function retag(value: Value, type: TypeExpr): Value {
  if (type.kind === TypeKind.Sized) {
    return isTyped(value) ? { kind: literalKind(type.suffix), value: value.value } : value;
  }
  // A &mut reference taken as & cannot be written through.
  if (type.kind === TypeKind.Ref) {
    return isRefValue(value) && isRefKind(value.kind)
      ? { kind: { referent: value.kind.referent, writable: type.writable }, target: value.target }
      : value;
  }
  // A struct's fields took their declared types when it was built.
  if (type.kind === TypeKind.Bool || type.kind === TypeKind.Struct || !isElements(value)) return value;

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

  // An array of the right length reports its first element that does not fit.
  if (isElements(value) && isArrayKind(value.kind) && type.kind === TypeKind.Array && BigInt(value.elements.length) === type.length) {
    const failure = value.elements.map((element) => annotate(source, type.element, element)).find((part) => !part.ok);
    if (failure !== undefined) return failure;
  }

  if (isTyped(value) && value.kind === ValueKind.Number && type.kind === TypeKind.Sized) {
    return err(
      interpretError(
        InterpretTuffReason.Overflow,
        FILES.evaluate,
        echoInput(source),
        `${value.value} is outside the range of ${type.suffix}`,
        "a value must fit the range of its sized type, and this one is outside it.",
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
      "the annotated type is a promise about the value, and the value does not keep it.",
      `give the value the type ${typeName(type)}, or change the annotation to match the value.`,
    ),
  );
}

/**
 * Range-checks the plain number literals that can be the value of an annotated let, including
 * those in branches that do not run. Literals inside arithmetic are not checked here; the runtime
 * check covers them.
 */
export function checkLiteralFits(source: string, expr: Expr, type: TypeExpr): Result<undefined, InterpretTuffError> {
  if (expr.kind === ExprKind.Literal) {
    if (expr.suffix !== "" || type.kind !== TypeKind.Sized) return ok(undefined);

    const fit = fitKind(literalKind(type.suffix), expr.value, source);
    if (!fit.ok) return fit;

    return ok(undefined);
  }
  if (expr.kind === ExprKind.Array && type.kind === TypeKind.Array) {
    for (const element of expr.elements) {
      const checked = checkLiteralFits(source, element, type.element);
      if (!checked.ok) return checked;
    }

    return ok(undefined);
  }
  if (expr.kind === ExprKind.If) {
    const then = checkLiteralFits(source, expr.thenBranch, type);
    if (!then.ok) return then;

    return checkLiteralFits(source, expr.elseBranch, type);
  }
  if (expr.kind === ExprKind.Block) return checkLiteralFits(source, expr.result, type);
  if (expr.kind === ExprKind.Match) {
    for (const arm of expr.arms) {
      const checked = checkLiteralFits(source, arm.value, type);
      if (!checked.ok) return checked;
    }

    return ok(undefined);
  }

  return ok(undefined);
}
