import type { BinaryExpr, Expr } from "../syntax/ast.ts";

/** The record of the operators the checker reads as other expressions: == and != on structs, each as the expression it stands for. */

const expansions = new WeakMap<object, Expr>();

/** Records that the checker read the operator expr as expansion, so every later pass treats it as that expression. */
export function recordOperatorExpansion(expr: BinaryExpr, expansion: Expr): void {
  expansions.set(expr, expansion);
}

/** The expression that node stands for, when node is an operator the checker read as one. */
export function operatorExpansion(node: object): Expr | undefined {
  return expansions.get(node);
}
