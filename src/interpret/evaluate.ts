import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import type { Operator } from "./tokenize.ts";
import type { Expr } from "./parse.ts";

const FILE = "src/interpret/evaluate.ts";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function checked(
  value: bigint,
  source: string,
): Result<bigint, InterpretTuffError> {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    return err(
      new InterpretTuffError(
        "too-large",
        FILE,
        echoInput(source),
        `result ${value} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`,
        `keep every intermediate result within ±${Number.MAX_SAFE_INTEGER}.`,
      ),
    );
  }
  return ok(value);
}

function apply(
  op: Operator,
  left: bigint,
  right: bigint,
  source: string,
): Result<bigint, InterpretTuffError> {
  switch (op) {
    case "+":
      return checked(left + right, source);
    case "-":
      return checked(left - right, source);
    case "*":
      return checked(left * right, source);
    case "/":
      if (right === 0n) {
        return err(
          new InterpretTuffError(
            "division-by-zero",
            FILE,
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

/** Computes the value of an expression tree. Each intermediate result must stay in the safe integer range. */
export function evaluate(
  source: string,
  expr: Expr,
): Result<bigint, InterpretTuffError> {
  if (expr.kind === "literal") {
    return checked(expr.value, source);
  }
  const left = evaluate(source, expr.left);
  if (!left.ok) return left;
  const right = evaluate(source, expr.right);
  if (!right.ok) return right;
  return apply(expr.op, left.value, right.value, source);
}
