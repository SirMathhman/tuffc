// Emits the JavaScript of an expression. Gives the name that holds the value, or undefined when the expression uses a
// construct that is not compiled yet.
import { ok } from "../../diagnostics/result.ts";
import { operatorExpansion } from "../semantics/struct-equality.ts";
import { evaluate } from "../semantics/evaluate.ts";
import { applyBinary, applyNot, booleanValue, scalarOperands, shortCircuits, type Value } from "../semantics/types/operate.ts";
import { ExprKind, type BinaryExpr, type Expr } from "../syntax/ast.ts";
import { emitOperation, freshName, type Emitter } from "./emitter.ts";

export function emitExpression(emitter: Emitter, expr: Expr): string | undefined {
  const { source, scope } = emitter;
  if (expr.kind === ExprKind.Literal || expr.kind === ExprKind.Boolean || expr.kind === ExprKind.Void) {
    return emitOperation(emitter, () => evaluate(source, expr, scope));
  }
  if (expr.kind === ExprKind.Not) {
    const operand = emitExpression(emitter, expr.operand);
    return operand === undefined ? undefined : emitOperation(emitter, (value: Value) => applyNot(source, value), operand);
  }
  if (expr.kind === ExprKind.Binary) return emitBinary(emitter, expr);
  // A block with no statements is its result.
  if (expr.kind === ExprKind.Block && expr.statements.length === 0) return emitExpression(emitter, expr.result);

  return undefined;
}

function emitBinary(emitter: Emitter, expr: BinaryExpr): string | undefined {
  const { source } = emitter;
  if (operatorExpansion(expr) !== undefined) return undefined;

  const left = emitExpression(emitter, expr.left);
  if (left === undefined) return undefined;

  // The right side runs only when the left one does not decide the result.
  const decided = emitOperation(emitter, (value: Value) => ok(booleanValue(shortCircuits(expr.op, value))), left);
  const result = freshName(emitter, "v");
  emitter.lines.push(`let ${result} = ${left};`, `if (${decided}.value !== 1n) {`);
  const right = emitExpression(emitter, expr.right);
  if (right === undefined) return undefined;

  const combined = emitOperation(
    emitter,
    (a: Value, b: Value) => {
      const operands = scalarOperands(source, expr.op, a, b);
      return operands.ok ? applyBinary(source, expr.op, operands.value[0], operands.value[1]) : operands;
    },
    left,
    right,
  );
  emitter.lines.push(`${result} = ${combined};`, "}");
  return result;
}
