import { Operator } from "../syntax/tokenize.ts";
import { ExprKind, type BinaryExpr, type CallExpr } from "../syntax/ast.ts";

/** The helpers that turn == and != between two struct variables into the calls eq(&a, &b) and neq(&a, &b). */

const operatorCalls = new WeakMap<object, CallExpr>();

/** Records that the checker read the operator expr as call, so every later pass treats it as that call. */
export function recordOperatorCall(expr: BinaryExpr, call: CallExpr): void {
  operatorCalls.set(expr, call);
}

/** The call that node stands for, when node is an operator the checker read as one. */
export function operatorCall(node: object): CallExpr | undefined {
  return operatorCalls.get(node);
}

/** The call that a == b or a != b stands for on structs, or undefined unless both sides are variable names. */
export function equalityCall(expr: BinaryExpr): CallExpr | undefined {
  if (expr.op !== Operator.Equal && expr.op !== Operator.NotEqual) return undefined;
  if (expr.left.kind !== ExprKind.Identifier || expr.right.kind !== ExprKind.Identifier) return undefined;

  return {
    kind: ExprKind.Call,
    name: expr.op === Operator.Equal ? "eq" : "neq",
    typeArgs: [],
    args: [expr.left, expr.right].map((side) => ({ kind: ExprKind.Ref, name: side.name, indexes: [], writable: false })),
  };
}
