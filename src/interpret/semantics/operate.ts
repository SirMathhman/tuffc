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
/** What is wrong with applying op to operands of these kinds: the cause and the fix. Shared by the runtime and check.ts. */
export interface OperandProblem {
  readonly cause: string;
  readonly fix: string;
}

/** The problem with applying op to operands of these kinds, or undefined when the kinds are allowed. */
export function operandProblem(
  op: Operator,
  left: ValueKind,
  right: ValueKind,
): OperandProblem | undefined {
  if (op === Operator.Equal || op === Operator.NotEqual) {
    if (left === right) return undefined;

    return {
      cause: `${op} compares a ${left} with a ${right}, where both sides must have the same type`,
      fix: `compare two numbers or two booleans, such as 1 ${op} 2 or true ${op} false.`,
    };
  }
  if (op === Operator.And || op === Operator.Or) {
    if (left === ValueKind.Boolean && right === ValueKind.Boolean) return undefined;

    return {
      cause: `${op} is used with a ${left} and a ${right}, where two booleans are required`,
      fix: `use booleans on both sides of ${op}, such as true ${op} false, or compare the numbers first, such as 1 < 2.`,
    };
  }
  if (left === ValueKind.Number && right === ValueKind.Number) return undefined;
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
      return checkedNumber(checked(a + b, source));
    case Operator.Minus:
      return checkedNumber(checked(a - b, source));
    case Operator.Times:
      return checkedNumber(checked(a * b, source));
    case Operator.Divide:
      return checkedNumber(divide(source, a, b));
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

/** Wraps an arithmetic result as a number value. */
function checkedNumber(result: Result<bigint, InterpretTuffError>): Result<Typed, InterpretTuffError> {
  if (!result.ok) return result;

  return ok({ kind: ValueKind.Number, value: result.value });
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
