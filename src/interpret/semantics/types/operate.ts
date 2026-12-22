import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { Operator } from "../../syntax/tokenize.ts";
import {
  type ArrayKind,
  type Kind,
  type RefKind,
  type StructKind,
  ValueKind,
  aKind,
  isRefKind,
  isScalarKind,
  isSizedKind,
  isStructKind,
  RANGES,
} from "./kinds.ts";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** A number or boolean and its value, as returned by evaluate. */
export interface Typed {
  readonly kind: ValueKind;
  readonly value: bigint;
}

/** An array and its elements, in order. Each element is a Value of the element type. */
// eslint-disable-next-line functional/type-declaration-immutability -- the elements are built by evaluate and never mutated
export interface ArrayValue {
  readonly kind: ArrayKind;
  readonly elements: readonly Value[];
}

/** A struct and its fields, in the order they are declared. */
// eslint-disable-next-line functional/type-declaration-immutability -- a kind may hold a parsed struct declaration, which is never mutated
export interface StructValue {
  readonly kind: StructKind;
  readonly elements: readonly Value[];
}

/** The storage of one number or boolean. */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface ScalarCell {
  kind: ValueKind;
  value: bigint;
}

/**
 * The storage of an array or struct: one cell per element or field, so each one can be
 * assigned on its own.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the element cells are updated in place by assignment
export interface AggregateCell {
  readonly kind: ArrayKind | StructKind;
  elements: MutableCell[];
}

/** The storage of a reference: the cell it points to, which assignment can change. */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface RefCell {
  readonly kind: RefKind;
  target: MutableCell;
}

/**
 * The one mutable value in the evaluator. Assignment must update a binding
 * in place, and the binding is shared by every scope and reference that can see it.
 */
export type MutableCell = ScalarCell | AggregateCell | RefCell;

/** A reference and the cell it points to. */
// eslint-disable-next-line functional/type-declaration-immutability -- the target is the shared storage that assignment updates in place
export interface RefValue {
  readonly kind: RefKind;
  readonly target: MutableCell;
}

/** Any value that evaluate returns. */
// eslint-disable-next-line functional/type-declaration-immutability -- an array value holds a readonly element list that evaluate builds once and never mutates
export type Value = Typed | ArrayValue | StructValue | RefValue;

/** Whether a value is an array or a struct, which holds its parts. */
export function isElements(value: Value): value is ArrayValue | StructValue {
  return "elements" in value;
}

export function isRefValue(value: Value): value is RefValue {
  return "target" in value;
}

export function isTyped(value: Value): value is Typed {
  return isScalarKind(value.kind);
}

/** Keeps a number inside the safe integer range. */
export function checked(
  value: bigint,
  source: string,
): Result<bigint, InterpretTuffError> {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    return err(
      interpretError(
        InterpretTuffReason.TooLarge,
        FILES.operate,
        echoInput(source),
        `result ${echoInput(value.toString())} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`,
        "a plain number is computed exactly only within the safe integer range, and this result is outside it.",
        `keep every intermediate result within ±${Number.MAX_SAFE_INTEGER}.`,
      ),
    );
  }

  return ok(value);
}

/**
 * Keeps a value inside the range of its type: the safe integer range for a Number, and
 * the type's own range for a sized integer. Leaving the range is an overflow.
 */
export function fitKind(kind: ValueKind, value: bigint, source: string): Result<bigint, InterpretTuffError> {
  const range = RANGES.get(kind);
  if (range === undefined) return checked(value, source);

  const [low, high] = range;
  if (value >= low && value <= high) return ok(value);

  return err(
    interpretError(
      InterpretTuffReason.Overflow,
      FILES.operate,
      echoInput(source),
      `${value} is outside the range of ${kind}, which holds ${low} to ${high}`,
      "a value must stay inside the range of its type, and this one leaves it.",
      `keep the value between ${low} and ${high}, or use a type with a wider range.`,
    ),
  );
}

export function booleanValue(value: boolean): Typed {
  return { kind: ValueKind.Boolean, value: value ? 1n : 0n };
}

function typeMismatch(
  source: string,
  cause: string,
  why: string,
  fix: string,
): Result<Typed, InterpretTuffError> {
  return err(
    interpretError(InterpretTuffReason.TypeMismatch, FILES.operate, echoInput(source), cause, why, fix),
  );
}

/** Computes + - * / on two numbers with compute. */
/** What is wrong with applying op to operands of these kinds: the cause, why, and fix. Shared by the runtime and check.ts. */
export interface OperandProblem {
  readonly reason: InterpretTuffReason;
  readonly cause: string;
  readonly why: string;
  readonly fix: string;
}

/** The problem with using an array, struct, or reference as an operand. None takes operators, so every operator reports it. */
function arrayProblem(op: Operator, kind: Kind): OperandProblem {
  if (isRefKind(kind)) {
    return {
      reason: InterpretTuffReason.ReferenceMisuse,
      cause: `${op} is used with ${aKind(kind)}, where a number or boolean is required`,
      why: "an operator reads a number or a boolean, and a reference is neither; the reference itself is not the value.",
      fix: "read the value it refers to with *, such as *r.",
    };
  }

  return {
    reason: InterpretTuffReason.TypeMismatch,
    cause: `${op} is used with ${aKind(kind)}, where a number or boolean is required`,
    why: "an operator reads a number or a boolean, and a struct or an array is neither.",
    fix: isStructKind(kind)
      ? "read one of its fields, such as p.x; operators do not apply to whole structs."
      : "index the array to use one of its elements, such as a[0]; operators do not apply to whole arrays.",
  };
}

/**
 * The fix when two numeric operands differ in type. A plain number next to a sized integer
 * takes that integer's suffix; two different sized integers need one of them changed.
 */
function sizedMixFix(op: Operator, left: ValueKind, right: ValueKind): string {
  if (left === ValueKind.Number && isSizedKind(right)) {
    return `give the plain number the suffix ${right.toUpperCase()}, such as 1${right.toUpperCase()} ${op} 2${right.toUpperCase()}.`;
  }
  if (isSizedKind(left) && right === ValueKind.Number) {
    return `give the plain number the suffix ${left.toUpperCase()}, such as 1${left.toUpperCase()} ${op} 2${left.toUpperCase()}.`;
  }

  return `give both sides the same type, such as 1U8 ${op} 2U8, using one suffix for both.`;
}

/** The problem with applying op to operands of these kinds, or undefined when the kinds are allowed. */
export function operandProblem(
  op: Operator,
  left: Kind,
  right: Kind,
): OperandProblem | undefined {
  if (!isScalarKind(left)) return arrayProblem(op, left);
  if (!isScalarKind(right)) return arrayProblem(op, right);
  if (op === Operator.Equal || op === Operator.NotEqual) {
    if (left === right) return undefined;

    return {
      reason: InterpretTuffReason.TypeMismatch,
      cause: `${op} compares a ${left} with a ${right}, where both sides must have the same type`,
      why: "== and != compare two values of one type, and these two have different types.",
      fix: isSizedKind(left) || isSizedKind(right)
        ? `compare two values of the same type, such as 1U8 ${op} 2U8.`
        : `compare two numbers or two booleans, such as 1 ${op} 2 or true ${op} false.`,
    };
  }
  if (op === Operator.And || op === Operator.Or) {
    if (left === ValueKind.Boolean && right === ValueKind.Boolean) return undefined;

    return {
      reason: InterpretTuffReason.TypeMismatch,
      cause: `${op} is used with a ${left} and a ${right}, where two booleans are required`,
      why: "&& and || combine two booleans, and a side here is not one.",
      fix: `use booleans on both sides of ${op}, such as true ${op} false, or compare the numbers first, such as 1 < 2.`,
    };
  }
  if (left !== ValueKind.Boolean && right !== ValueKind.Boolean) {
    if (left === right) return undefined;

    return {
      reason: InterpretTuffReason.TypeMismatch,
      cause: `${op} is used with a ${left} and a ${right}, where both sides must have the same type`,
      why: "a numeric operator needs both sides of one type, and these two differ.",
      fix: sizedMixFix(op, left, right),
    };
  }
  if (op === Operator.Plus || op === Operator.Minus || op === Operator.Times || op === Operator.Divide) {
    return {
      reason: InterpretTuffReason.TypeMismatch,
      cause: `a boolean is used with the arithmetic operator ${op}, where a number is required`,
      why: "+ - * / act on numbers, and a boolean is not one.",
      fix: "use numbers with + - * /, such as 1 + 1; combine booleans with && || or !.",
    };
  }

  return {
    reason: InterpretTuffReason.TypeMismatch,
    cause: `${op} compares a ${left} with a ${right}, where two numbers are required`,
    why: "the ordering operators compare numbers, and a boolean is not one.",
    fix: `use numbers on both sides of ${op}, such as 1 ${op} 2; booleans can only be compared with == or !=. To test a range, write 1 < x && x < 3.`,
  };
}

function divide(
  source: string,
  kind: ValueKind,
  left: bigint,
  right: bigint,
): Result<bigint, InterpretTuffError> {
  if (right === 0n) {
    return err(
      interpretError(
        InterpretTuffReason.DivisionByZero,
        FILES.operate,
        echoInput(source),
        "the divisor after / is 0",
        "a number cannot be divided by zero, so the division has no result.",
        "use a non-zero divisor.",
      ),
    );
  }

  // BigInt division truncates toward zero.
  return fitKind(kind, left / right, source);
}

/** Whether left alone decides && or ||, so the right operand must not run. */
export function shortCircuits(op: Operator, left: Value): boolean {
  if (!isTyped(left) || left.kind !== ValueKind.Boolean) return false;
  if (op === Operator.And) return left.value === 0n;

  return op === Operator.Or && left.value !== 0n;
}

/** Applies a binary operator to two values that have already been evaluated. */
export function applyBinary(
  source: string,
  op: Operator,
  left: Typed,
  right: Typed,
): Result<Typed, InterpretTuffError> {
  const problem = operandProblem(op, left.kind, right.kind);
  if (problem !== undefined) return err(problemError(source, problem));

  const a = left.value;
  const b = right.value;
  switch (op) {
    case Operator.Plus:
      return typedOf(left.kind, fitKind(left.kind, a + b, source));
    case Operator.Minus:
      return typedOf(left.kind, fitKind(left.kind, a - b, source));
    case Operator.Times:
      return typedOf(left.kind, fitKind(left.kind, a * b, source));
    case Operator.Divide:
      return typedOf(left.kind, divide(source, left.kind, a, b));
    case Operator.Equal:
      return ok(booleanValue(a === b));
    case Operator.NotEqual:
      return ok(booleanValue(a !== b));
    case Operator.Less:
      return ok(booleanValue(a < b));
    case Operator.Greater:
      return ok(booleanValue(a > b));
    case Operator.LessEqual:
      return ok(booleanValue(a <= b));
    case Operator.GreaterEqual:
      return ok(booleanValue(a >= b));
    case Operator.And:
      return ok(booleanValue(a !== 0n && b !== 0n));
    case Operator.Or:
      return ok(booleanValue(a !== 0n || b !== 0n));
  }
}

/**
 * Narrows two evaluated operands to numbers or booleans for applyBinary. An
 * array operand is reported with the operator's problem.
 */
export function scalarOperands(
  source: string,
  op: Operator,
  left: Value,
  right: Value,
): Result<[Typed, Typed], InterpretTuffError> {
  if (isTyped(left) && isTyped(right)) return ok([left, right]);

  return err(problemError(source, arrayProblem(op, isTyped(left) ? right.kind : left.kind)));
}

/** The diagnostic for an operand problem found while running. */
function problemError(source: string, problem: OperandProblem): InterpretTuffError {
  return interpretError(problem.reason, FILES.operate, echoInput(source), problem.cause, problem.why, problem.fix);
}

/** Wraps an arithmetic result as a value of the operands' type. */
function typedOf(kind: ValueKind, result: Result<bigint, InterpretTuffError>): Result<Typed, InterpretTuffError> {
  if (!result.ok) return result;

  return ok({ kind, value: result.value });
}

/** Applies ! to a value that has already been evaluated. */
export function applyNot(
  source: string,
  operand: Value,
): Result<Typed, InterpretTuffError> {
  if (isRefValue(operand)) {
    return err(
      interpretError(
        InterpretTuffReason.ReferenceMisuse,
        FILES.operate,
        echoInput(source),
        `! is used with ${aKind(operand.kind)}, where a boolean is required`,
        "a ! reads a boolean, and a reference is not one.",
        "read the value it refers to with *, such as !*r.",
      ),
    );
  }
  if (!isTyped(operand) || operand.kind !== ValueKind.Boolean) {
    return typeMismatch(
      source,
      `! is used with ${aKind(operand.kind)}, where a boolean is required`,
      "! inverts a boolean, and this value is not one.",
      "use ! on a boolean, such as !true or !(1 < 2).",
    );
  }

  return ok(booleanValue(operand.value === 0n));
}
