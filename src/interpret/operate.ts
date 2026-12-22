import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { Operator } from "./tokenize.ts";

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
        `result ${value} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`,
        `keep every intermediate result within ±${Number.MAX_SAFE_INTEGER}.`,
      ),
    );
  }

  return ok(value);
}

/** Computes one of + - * / on two numbers. */
export function arithmetic(
  op: Operator,
  left: bigint,
  right: bigint,
  source: string,
): Result<bigint, InterpretTuffError> {
  switch (op) {
    case Operator.Plus:
      return checked(left + right, source);
    case Operator.Minus:
      return checked(left - right, source);
    case Operator.Times:
      return checked(left * right, source);
    case Operator.Divide:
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
}
