import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { Operator } from "../../syntax/tokenize.ts";
import type { StructType } from "../../syntax/ast.ts";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * The type of a value. Booleans are stored as 1 for true and 0 for false. The sized
 * integer types have a fixed range, and only the same type can be combined with them.
 */
export enum ValueKind {
  Number = "number",
  Boolean = "boolean",
  U8 = "u8",
  U16 = "u16",
  U32 = "u32",
  I8 = "i8",
  I16 = "i16",
  I32 = "i32",
}

/** The smallest and largest value of each sized integer type. */
const RANGES: ReadonlyMap<ValueKind, readonly [bigint, bigint]> = new Map<ValueKind, readonly [bigint, bigint]>([
  [ValueKind.U8, [0n, 255n]],
  [ValueKind.U16, [0n, 65535n]],
  [ValueKind.U32, [0n, 4294967295n]],
  [ValueKind.I8, [-128n, 127n]],
  [ValueKind.I16, [-32768n, 32767n]],
  [ValueKind.I32, [-2147483648n, 2147483647n]],
]);

/** Whether a value is inside the range of a sized type. */
export function inRange(kind: ValueKind, value: bigint): boolean {
  const range = RANGES.get(kind);
  return range === undefined || (value >= range[0] && value <= range[1]);
}

/** Whether a kind is a sized integer type, such as U8. */
export function isSizedKind(kind: ValueKind): boolean {
  return RANGES.has(kind);
}

/** The type of a number literal with this suffix, such as U8 for 100U8. Without a suffix it is a Number. */
export function literalKind(suffix: string): ValueKind {
  return [...RANGES.keys()].find((kind) => kind.toUpperCase() === suffix) ?? ValueKind.Number;
}

/**
 * The type of an array: every element has the element type, which may itself be an array type.
 * The length is the number of elements, when it is known before running. It is absent for an
 * element read and for an if whose branches have different lengths.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- a kind may hold a parsed struct declaration, which is never mutated
export interface ArrayKind {
  readonly element: Kind;
  readonly length?: number;
}

/** The type of a struct value, as it was declared. */
// eslint-disable-next-line functional/type-declaration-immutability -- a kind may hold a parsed struct declaration, which is never mutated
export interface StructKind {
  readonly struct: StructType;
}

/** The type of a value: a number or boolean, an array of one type, or a struct. */
// eslint-disable-next-line functional/type-declaration-immutability -- a kind may hold a parsed struct declaration, which is never mutated
export type Kind = ValueKind | ArrayKind | StructKind;

export function isArrayKind(kind: Kind): kind is ArrayKind {
  return !isScalarKind(kind) && "element" in kind;
}

export function isStructKind(kind: Kind): kind is StructKind {
  return !isScalarKind(kind) && "struct" in kind;
}

export function isScalarKind(kind: Kind): kind is ValueKind {
  return typeof kind === "string";
}

/** Whether two types are the same. Lengths are not compared here; assignment checks them separately. */
export function sameKind(a: Kind, b: Kind): boolean {
  if (isArrayKind(a) && isArrayKind(b)) return sameKind(a.element, b.element);
  if (isStructKind(a) && isStructKind(b)) return a.struct.id === b.struct.id;

  return a === b;
}

/** The name of a type without its article, such as number or array of number. */
export function kindName(kind: Kind): string {
  if (isScalarKind(kind)) return kind;
  if (isStructKind(kind)) return kind.struct.name;

  return `array of ${kindName(kind.element)}`;
}

/** The name of a type with its article, such as a number or an array of number. */
export function aKind(kind: Kind): string {
  if (isScalarKind(kind)) return `a ${kind}`;
  if (isStructKind(kind)) return `a struct ${kind.struct.name}`;

  return `an ${kindName(kind)}`;
}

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

/** Any value that evaluate returns. */
// eslint-disable-next-line functional/type-declaration-immutability -- an array value holds a readonly element list that evaluate builds once and never mutates
export type Value = Typed | ArrayValue | StructValue;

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
  fix: string,
): Result<Typed, InterpretTuffError> {
  return err(
    interpretError(InterpretTuffReason.TypeMismatch, FILES.operate, echoInput(source), cause, fix),
  );
}

/** Computes + - * / on two numbers with compute. */
/** What is wrong with applying op to operands of these kinds: the cause and the fix. Shared by the runtime and check.ts. */
export interface OperandProblem {
  readonly cause: string;
  readonly fix: string;
}

/** The problem with using an array or struct as an operand. Neither takes operators, so every operator reports it. */
function arrayProblem(op: Operator, kind: Kind): OperandProblem {
  return {
    cause: `${op} is used with ${aKind(kind)}, where a number or boolean is required`,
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
      cause: `${op} compares a ${left} with a ${right}, where both sides must have the same type`,
      fix: isSizedKind(left) || isSizedKind(right)
        ? `compare two values of the same type, such as 1U8 ${op} 2U8.`
        : `compare two numbers or two booleans, such as 1 ${op} 2 or true ${op} false.`,
    };
  }
  if (op === Operator.And || op === Operator.Or) {
    if (left === ValueKind.Boolean && right === ValueKind.Boolean) return undefined;

    return {
      cause: `${op} is used with a ${left} and a ${right}, where two booleans are required`,
      fix: `use booleans on both sides of ${op}, such as true ${op} false, or compare the numbers first, such as 1 < 2.`,
    };
  }
  if (left !== ValueKind.Boolean && right !== ValueKind.Boolean) {
    if (left === right) return undefined;

    return {
      cause: `${op} is used with a ${left} and a ${right}, where both sides must have the same type`,
      fix: sizedMixFix(op, left, right),
    };
  }
  if (op === Operator.Plus || op === Operator.Minus || op === Operator.Times || op === Operator.Divide) {
    return {
      cause: `a boolean is used with the arithmetic operator ${op}, where a number is required`,
      fix: "use numbers with + - * /, such as 1 + 1; combine booleans with && || or !.",
    };
  }

  return {
    cause: `${op} compares a ${left} with a ${right}, where two numbers are required`,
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
  if (problem !== undefined) {
    return err(
      interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.operate,
        echoInput(source),
        problem.cause,
        problem.fix,
      ),
    );
  }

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

  const problem = arrayProblem(op, isTyped(left) ? right.kind : left.kind);
  return err(
    interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.operate,
      echoInput(source),
      problem.cause,
      problem.fix,
    ),
  );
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
  if (!isTyped(operand) || operand.kind !== ValueKind.Boolean) {
    return typeMismatch(
      source,
      `! is used with ${aKind(operand.kind)}, where a boolean is required`,
      "use ! on a boolean, such as !true or !(1 < 2).",
    );
  }

  return ok(booleanValue(operand.value === 0n));
}
