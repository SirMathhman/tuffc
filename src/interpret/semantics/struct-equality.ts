import { Operator } from "../syntax/tokenize.ts";
import { ExprKind, TypeKind, type BinaryExpr, type CallExpr, type TypeExpr } from "../syntax/ast.ts";
import { takesReceiver } from "./receiver-call.ts";

/** The helpers that turn == and != between two struct variables into the calls eq(&a, &b) and neq(&a, &b). */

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

/** Whether a fn has exactly the form (&T.this, other : &T) for the struct T: two shared references to it. */
export function comparesStruct(params: readonly TypeExpr[], struct: string): boolean {
  return params.length === 2 && params.every((type) => type.kind === TypeKind.Ref && !type.writable && takesReceiver(type, struct));
}
