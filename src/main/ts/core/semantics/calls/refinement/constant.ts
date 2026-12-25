// The value of a constant in a condition: a number, or + and - of constants, such as U8::MAX - 1U8. Every narrowing reads its
// constants here, so a condition takes the same bounds as a written refinement.
import { ExprKind, type Expr } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { SUFFIX_RANGES, Suffix } from "../../../syntax/nodes/ast-kinds.ts";

/** A constant's value, and the suffix that gives its type, which is "" for plain numbers. */
export interface Constant {
  readonly value: bigint;
  readonly suffix: string;
}

/**
 * The constant an expression writes, or undefined when it is none. A condition runs, so a sum or difference whose value leaves
 * its type's range would overflow and is not a constant, and neither is one that mixes two types.
 */
export function constantOf(expr: Expr): Constant | undefined {
  if (expr.kind === ExprKind.Literal) return { value: expr.value, suffix: expr.suffix };
  if (expr.kind !== ExprKind.Binary || (expr.op !== Operator.Plus && expr.op !== Operator.Minus)) return undefined;

  const left = constantOf(expr.left);
  const right = constantOf(expr.right);
  if (left === undefined || right === undefined) return undefined;
  if (left.suffix !== "" && right.suffix !== "" && left.suffix !== right.suffix) return undefined;

  const suffix = left.suffix || right.suffix;
  const value = expr.op === Operator.Plus ? left.value + right.value : left.value - right.value;
  const type = Object.values(Suffix).find((candidate) => candidate === suffix);
  const range = type === undefined ? undefined : SUFFIX_RANGES[type];

  return range !== undefined && (value < range[0] || value > range[1]) ? undefined : { value, suffix };
}
