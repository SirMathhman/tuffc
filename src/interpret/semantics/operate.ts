import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { Operator } from "../syntax/tokenize.ts";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** The type of a value. Booleans are stored as 1 for true and 0 for false. */
export enum ValueKind {
  Number = "number",
  Boolean = "boolean",
}

/** A value and its type, as returned by evaluate. */
export interface Typed {
  readonly kind: ValueKind;
  readonly value: bigint;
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
function numeric(
  source: string,
  op: Operator,
  left: Typed,
  right: Typed,
  compute: () => Result<bigint, InterpretTuffError>,
): Result<Typed, InterpretTuffError> {
  if (left.kind === ValueKind.Boolean || right.kind === ValueKind.Boolean) {
    return typeMismatch(
      source,
      `a boolean is used with the arithmetic operator ${op}, where a number is required`,
      "use numbers with + - * /, such as 1 + 1; combine booleans with && || or !.",
    );
  }

  const result = compute();
  if (!result.ok) return result;

  return ok({ kind: ValueKind.Number, value: result.value });
}

function divide(
  source: string,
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
  return checked(left / right, source);
}

/** Returns result, the outcome of < > <= or >=, if both operands are numbers. */
function ordering(
  source: string,
  op: Operator,
  left: Typed,
  right: Typed,
  result: boolean,
): Result<Typed, InterpretTuffError> {
  if (left.kind !== ValueKind.Number || right.kind !== ValueKind.Number) {
    return typeMismatch(
      source,
      `${op} compares a ${left.kind} with a ${right.kind}, where two numbers are required`,
      `use numbers on both sides of ${op}, such as 1 ${op} 2; booleans can only be compared with == or !=. To test a range, write 1 < x && x < 3.`,
    );
  }

  return ok(booleanValue(result));
}

/** Returns result, the outcome of == or !=, if both operands have the same type. */
function equality(
  source: string,
  op: Operator,
  left: Typed,
  right: Typed,
  result: boolean,
): Result<Typed, InterpretTuffError> {
  if (left.kind !== right.kind) {
    return typeMismatch(
      source,
      `${op} compares a ${left.kind} with a ${right.kind}, where both sides must have the same type`,
      `compare two numbers or two booleans, such as 1 ${op} 2 or true ${op} false.`,
    );
  }

  return ok(booleanValue(result));
}

/** Returns result, the outcome of && or ||, if both operands are booleans. */
function logical(
  source: string,
  op: Operator,
  left: Typed,
  right: Typed,
  result: boolean,
): Result<Typed, InterpretTuffError> {
  if (left.kind !== ValueKind.Boolean || right.kind !== ValueKind.Boolean) {
    return typeMismatch(
      source,
      `${op} is used with a ${left.kind} and a ${right.kind}, where two booleans are required`,
      `use booleans on both sides of ${op}, such as true ${op} false, or compare the numbers first, such as 1 < 2.`,
    );
  }

  return ok(booleanValue(result));
}

/** Whether left alone decides && or ||, so the right operand must not run. */
export function shortCircuits(op: Operator, left: Typed): boolean {
  if (left.kind !== ValueKind.Boolean) return false;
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
  const a = left.value;
  const b = right.value;
  switch (op) {
    case Operator.Plus:
      return numeric(source, op, left, right, () => checked(a + b, source));
    case Operator.Minus:
      return numeric(source, op, left, right, () => checked(a - b, source));
    case Operator.Times:
      return numeric(source, op, left, right, () => checked(a * b, source));
    case Operator.Divide:
      return numeric(source, op, left, right, () => divide(source, a, b));
    case Operator.Equal:
      return equality(source, op, left, right, a === b);
    case Operator.NotEqual:
      return equality(source, op, left, right, a !== b);
    case Operator.Less:
      return ordering(source, op, left, right, a < b);
    case Operator.Greater:
      return ordering(source, op, left, right, a > b);
    case Operator.LessEqual:
      return ordering(source, op, left, right, a <= b);
    case Operator.GreaterEqual:
      return ordering(source, op, left, right, a >= b);
    case Operator.And:
      return logical(source, op, left, right, a !== 0n && b !== 0n);
    case Operator.Or:
      return logical(source, op, left, right, a !== 0n || b !== 0n);
  }
}

/** Applies ! to a value that has already been evaluated. */
export function applyNot(
  source: string,
  operand: Typed,
): Result<Typed, InterpretTuffError> {
  if (operand.kind !== ValueKind.Boolean) {
    return typeMismatch(
      source,
      `! is used with a ${operand.kind}, where a boolean is required`,
      "use ! on a boolean, such as !true or !(1 < 2).",
    );
  }

  return ok(booleanValue(operand.value === 0n));
}
