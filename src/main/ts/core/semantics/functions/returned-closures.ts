// The closures that a fn or closure returns, each written as its result. Such a closure outlives the body, so it takes ownership
// of the names of the body that it uses, where any other closure borrows them.
import { ExprKind, StatementKind, type Expr, type LambdaExpr } from "../../syntax/base/ast.ts";

const owning = new WeakSet<LambdaExpr>();

/** Whether the closure was found to be a result of the body that holds it. */
export function isReturned(expr: LambdaExpr): boolean {
  return owning.has(expr);
}

/** Records each closure that a body gives as its result: its final value, or the value of a return in it. */
export function markReturned(body: Expr): void {
  markResult(body);
  markReturns(body);
}

function markResult(expr: Expr): void {
  if (expr.kind === ExprKind.Lambda) owning.add(expr);
  if (expr.kind === ExprKind.Block) markResult(expr.result);
  if (expr.kind === ExprKind.If) {
    markResult(expr.thenBranch);
    markResult(expr.elseBranch);
  }
  if (expr.kind === ExprKind.Match) {
    for (const arm of expr.arms) markResult(arm.value);
  }
}

/** Finds each return inside a node. A nested fn or closure has returns of its own, which are not this body's. */
function markReturns(node: unknown): void {
  if (Array.isArray(node)) {
    for (const part of node) markReturns(part);

    return;
  }
  if (typeof node !== "object" || node === null || !("kind" in node)) return;
  if (node.kind === StatementKind.Fn || node.kind === ExprKind.Lambda) return;
  if (node.kind === StatementKind.Return && "value" in node && isExpr(node.value)) markResult(node.value);
  for (const part of Object.values(node)) markReturns(part);
}

function isExpr(value: unknown): value is Expr {
  return typeof value === "object" && value !== null && "kind" in value;
}
