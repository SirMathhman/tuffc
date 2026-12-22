import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";
import type { Operator } from "./tokenize.ts";
import type { Expr } from "./parse.ts";

const FILE = "src/interpret/evaluate.ts";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function checked(value: bigint, source: string): bigint {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    throw new InterpretTuffError(
      "too-large",
      FILE,
      echoInput(source),
      `result ${value} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`,
      `keep every intermediate result within ±${Number.MAX_SAFE_INTEGER}.`,
    );
  }
  return value;
}

function apply(
  op: Operator,
  left: bigint,
  right: bigint,
  source: string,
): bigint {
  switch (op) {
    case "+":
      return checked(left + right, source);
    case "-":
      return checked(left - right, source);
    case "*":
      return checked(left * right, source);
    case "/":
      if (right === 0n) {
        throw new InterpretTuffError(
          "division-by-zero",
          FILE,
          echoInput(source),
          "the divisor after / is 0",
          "use a non-zero divisor.",
        );
      }
      // BigInt division truncates toward zero.
      return checked(left / right, source);
  }
}

/** Computes the value of an expression tree. Each intermediate result must stay in the safe integer range. */
export function evaluate(source: string, expr: Expr): bigint {
  if (expr.kind === "literal") {
    return checked(expr.value, source);
  }
  return apply(
    expr.op,
    evaluate(source, expr.left),
    evaluate(source, expr.right),
    source,
  );
}
