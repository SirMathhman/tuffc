// Emits the JavaScript of an expression. Gives the name that holds the value, or undefined when the expression uses a
// construct that is not compiled yet.
import { err, ok } from "../../diagnostics/result.ts";
import { FILES } from "../../diagnostics/diagnostic.ts";
import { sizedValue } from "../semantics/matching/joined.ts";
import { unknownName, valueOf } from "../semantics/scope.ts";
import { movedReads } from "../semantics/types/move-reads.ts";
import { operatorExpansion } from "../semantics/struct-equality.ts";
import { evaluate } from "../semantics/evaluate.ts";
import { applyBinary, applyNot, booleanValue, scalarOperands, shortCircuits, type Value } from "../semantics/types/operate.ts";
import { ExprKind, type BinaryExpr, type BlockExpr, type Expr } from "../syntax/ast.ts";
import { emitStatements } from "./emit-statements.ts";
import { emitOperation, freshName, type Emitter } from "./emitter.ts";
import type { Names } from "./names.ts";

export function emitExpression(emitter: Emitter, names: Names, expr: Expr): string | undefined {
  const { source, scope } = emitter;
  if (expr.kind === ExprKind.Literal || expr.kind === ExprKind.Boolean || expr.kind === ExprKind.Void) {
    return emitOperation(emitter, () => evaluate(source, expr, scope));
  }
  if (expr.kind === ExprKind.Not) {
    const operand = emitExpression(emitter, names, expr.operand);
    return operand === undefined ? undefined : emitOperation(emitter, (value: Value) => applyNot(source, value), operand);
  }
  if (expr.kind === ExprKind.Binary) return emitBinary(emitter, names, expr);
  if (expr.kind === ExprKind.Block) return emitBlock(emitter, names, expr);
  if (expr.kind === ExprKind.Identifier) return emitRead(emitter, names, expr.name, expr.local === true || movedReads.has(expr));

  return undefined;
}

function emitRead(emitter: Emitter, names: Names, name: string, unsupported: boolean): string | undefined {
  const { source } = emitter;
  const variable = names.variables.get(name);
  if (variable === undefined || unsupported) return undefined;

  return emitOperation(emitter, () => {
    const cell = emitter.slots[variable.slot];
    return cell === undefined ? err(unknownName(FILES.evaluate, source, name)) : ok(valueOf(cell));
  });
}

function emitBlock(emitter: Emitter, names: Names, expr: BlockExpr): string | undefined {
  const { source } = emitter;
  const result = freshName(emitter, "v");
  emitter.lines.push(`let ${result};`, "{");
  const inner = emitStatements(emitter, names, expr.statements, emitExpression);
  if (inner === undefined) return undefined;

  const value = emitExpression(emitter, inner, expr.result);
  if (value === undefined) return undefined;

  emitter.lines.push(`${result} = ${value};`, "}");
  return emitOperation(emitter, (given: Value) => sizedValue(source, expr, ok(given)), result);
}

function emitBinary(emitter: Emitter, names: Names, expr: BinaryExpr): string | undefined {
  const { source } = emitter;
  if (operatorExpansion(expr) !== undefined) return undefined;

  const left = emitExpression(emitter, names, expr.left);
  if (left === undefined) return undefined;

  // The right side runs only when the left one does not decide the result.
  const decided = emitOperation(emitter, (value: Value) => ok(booleanValue(shortCircuits(expr.op, value))), left);
  const result = freshName(emitter, "v");
  emitter.lines.push(`let ${result} = ${left};`, `if (${decided}.value !== 1n) {`);
  const right = emitExpression(emitter, names, expr.right);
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
