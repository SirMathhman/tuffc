// Emits the JavaScript of an expression. Gives the name that holds the value, or undefined when the expression uses a
// construct that is not compiled yet.
import { err, ok } from "../core/diagnostics/result.ts";
import { FILES } from "../core/diagnostics/diagnostic.ts";
import { sizedValue } from "../core/semantics/matching/joined.ts";
import { unknownName, valueOf } from "../core/semantics/scope.ts";
import { compareText } from "../core/semantics/arrays/text.ts";
import { matchesType } from "../core/semantics/types/type-test.ts";
import { Operator } from "../core/syntax/tokenize.ts";
import { operatorExpansion } from "../core/semantics/struct-equality.ts";
import { evaluate } from "../core/semantics/evaluate.ts";
import { applyBinary, applyNot, booleanValue, scalarOperands, shortCircuits, type Value } from "../core/semantics/types/operate.ts";
import { ExprKind, type BinaryExpr, type BlockExpr, type Expr, type IfExpr, type IsExpr, type IsPatternExpr, type HostExpr, type IdentifierExpr } from "../core/syntax/ast.ts";
import { substitute } from "../core/syntax/types/instantiate.ts";
import { evaluateHost, replayHost } from "../core/semantics/calls/host/host.ts";
import { movedReads } from "../core/semantics/types/move-reads.ts";
import { toCell } from "../core/semantics/scope.ts";
import { isFresh } from "../core/syntax/access.ts";
import { dropsReplaced, emitDrops, markMoved, ownerScope } from "./drops/emit-drops.ts";
import { emitCall } from "./calls/emit-call.ts";
import { emitHeld } from "./emit-library.ts";
import { emitFnValue, emitLambda } from "./calls/emit-values.ts";
import { emitThis } from "./calls/emit-methods.ts";
import { emitMatch } from "./emit-patterns.ts";
import { matchesPattern } from "../core/semantics/matching/patterns.ts";
import { emitCondition, emitStatements } from "./emit-statements.ts";
import { emitOperation, freshName, type Emitter } from "./emitter.ts";
import type { Names } from "./names.ts";

export function emitExpression(emitter: Emitter, names: Names, expr: Expr): string | undefined {
  const { source, scope } = emitter;
  if (expr.kind === ExprKind.Literal || expr.kind === ExprKind.Boolean || expr.kind === ExprKind.Void || expr.kind === ExprKind.Text) {
    // A literal gives the same value or the same error every time, and no operation changes a value, so it is built once.
    const value = evaluate(source, expr, scope);
    return emitOperation(emitter, () => value);
  }
  if (expr.kind === ExprKind.ThisScope) return emitThis(emitter, names, expr.out === true);
  if (expr.kind === ExprKind.Host) return emitHost(emitter, names, expr);
  if (expr.kind === ExprKind.Not) {
    const operand = emitExpression(emitter, names, expr.operand);
    return operand === undefined ? undefined : emitOperation(emitter, (value: Value) => applyNot(source, value), operand);
  }
  if (expr.kind === ExprKind.Is) return emitIs(emitter, names, expr);
  // A contract object is the reference it was made from.
  if (expr.kind === ExprKind.ContractObject) return emitExpression(emitter, names, expr.value);
  if (expr.kind === ExprKind.Binary) return emitBinary(emitter, names, expr);
  if (expr.kind === ExprKind.Block) return emitBlock(emitter, names, expr);
  if (expr.kind === ExprKind.If) return emitIf(emitter, names, expr);
  if (expr.kind === ExprKind.Call) return emitCall(emitter, names, expr, emitExpression);
  if (expr.kind === ExprKind.Match) return emitMatch(emitter, names, expr, emitExpression);
  if (expr.kind === ExprKind.IsPattern) return emitIsPattern(emitter, names, expr);
  if (expr.kind === ExprKind.Lambda) return emitLambda(emitter, names, expr, emitExpression);
  if (expr.kind === ExprKind.Identifier) return emitName(emitter, names, expr);

  return emitHeld(emitter, names, expr, emitExpression);
}

/** The body of an extern fn: it takes the result the interpreter's call of the host had, or calls the host in a run of its own. */
function emitHost(emitter: Emitter, names: Names, expr: HostExpr): string | undefined {
  const { source, scope } = emitter;
  const params = expr.params.flatMap((param) => names.variables.get(param) ?? []);
  if (params.length !== expr.params.length) return undefined;

  return emitOperation(emitter, () => {
    const bound = expr.params.flatMap((param, index) => {
      const cell = emitter.slots[params[index]?.slot ?? -1];
      return cell === undefined ? [] : [{ param, cell }];
    });
    if (scope.budget.replay === undefined) {
      return evaluateHost(source, expr, { ...scope, bindings: new Map(bound.map(({ param, cell }) => [param, { mutable: false, cell }])) });
    }

    return replayHost(source, expr, bound.map(({ cell }) => valueOf(cell)), scope, emitter.replay.shift());
  });
}

function emitIs(emitter: Emitter, names: Names, expr: IsExpr): string | undefined {
  const operand = emitExpression(emitter, names, expr.operand);
  if (operand === undefined) return undefined;

  const drop = dropsReplaced(emitter, names);
  return emitOperation(
    emitter,
    (value: Value) => {
      const matched = booleanValue(matchesType(value, substitute(expr.type, emitter.typeArgs)));
      // An operand that no place holds ends once it has been tested.
      const ended = emitter.hasDrops && isFresh(expr.operand) ? drop(toCell(value)) : ok(undefined);
      return ended.ok ? ok(matched) : ended;
    },
    operand,
  );
}

function emitIsPattern(emitter: Emitter, names: Names, expr: IsPatternExpr): string | undefined {
  const operand = emitExpression(emitter, names, expr.operand);
  return operand === undefined ? undefined : emitOperation(emitter, (value: Value) => ok(booleanValue(matchesPattern(expr.pattern, value, emitter.typeArgs))), operand);
}

/** Emits the value of a name: a let, or a declared fn used as a value. */
function emitName(emitter: Emitter, names: Names, expr: IdentifierExpr): string | undefined {
  const { name } = expr;
  const declared = names.variables.has(name) ? undefined : names.functions.get(name);
  const fn = declared?.declared.methodValue === true ? { ...declared, names } : declared;
  return fn === undefined ? emitRead(emitter, names, expr) : emitFnValue(emitter, names, name, fn);
}

function emitRead(emitter: Emitter, names: Names, expr: IdentifierExpr): string | undefined {
  const { source } = emitter;
  const { name } = expr;
  const variable = names.variables.get(name);
  // A name that nothing holds here fails when it is read, as the interpreter's read of it does.
  if (variable === undefined) return emitOperation(emitter, () => evaluate(source, expr, ownerScope(emitter, names)));

  return emitOperation(emitter, () => {
    const cell = emitter.slots[variable.slot];
    if (cell === undefined) return err(unknownName(FILES.evaluate, source, name));

    const value = valueOf(cell);
    if (movedReads.has(expr)) markMoved(emitter, variable.slot);

    return ok(value);
  });
}

function emitBlock(emitter: Emitter, names: Names, expr: BlockExpr): string | undefined {
  const { source } = emitter;
  const result = freshName(emitter, "v");
  // The label is what a yield among the statements leaves.
  emitter.lines.push(`let ${result};`, `b${result}: {`);
  const entry = { ...names, yieldsTo: result, yieldDepth: names.pending?.length ?? 0 };
  const inner = emitStatements(emitter, entry, expr.statements, expr.result, emitExpression);
  if (inner === undefined) return undefined;

  const value = emitExpression(emitter, { ...inner.names, yieldsTo: names.yieldsTo, yieldDepth: names.yieldDepth }, expr.result);
  if (value === undefined) return undefined;

  emitDrops(emitter, names, inner.closing);

  emitter.lines.push(`${result} = ${value};`, "}");
  return emitOperation(emitter, (given: Value) => sizedValue(source, expr, ok(given)), result);
}

function emitIf(emitter: Emitter, names: Names, expr: IfExpr): string | undefined {
  const { source } = emitter;
  const holds = emitCondition(emitter, names, "if", expr.condition, emitExpression);
  if (holds === undefined) return undefined;

  const result = freshName(emitter, "v");
  emitter.lines.push(`let ${result};`, `if (${holds}) {`);
  const thenValue = emitExpression(emitter, names, expr.thenBranch);
  if (thenValue === undefined) return undefined;

  emitter.lines.push(`${result} = ${thenValue};`, "} else {");
  const elseValue = emitExpression(emitter, names, expr.elseBranch);
  if (elseValue === undefined) return undefined;

  emitter.lines.push(`${result} = ${elseValue};`, "}");
  return emitOperation(emitter, (given: Value) => sizedValue(source, expr, ok(given)), result);
}

function emitBinary(emitter: Emitter, names: Names, expr: BinaryExpr): string | undefined {
  const { source, scope } = emitter;
  const expansion = operatorExpansion(expr);
  if (expansion !== undefined) return emitExpression(emitter, names, expansion);

  const left = emitExpression(emitter, names, expr.left);
  if (left === undefined) return undefined;

  // The right side of && and || runs only when the left one does not decide the result.
  const skips = expr.op === Operator.And || expr.op === Operator.Or;
  const decided = skips ? emitOperation(emitter, (value: Value) => ok(booleanValue(shortCircuits(expr.op, value))), left) : undefined;
  const result = freshName(emitter, "v");
  emitter.lines.push(`let ${result} = ${left};`, decided === undefined ? "{" : `if (${decided}.value !== 1n) {`);
  const right = emitExpression(emitter, names, expr.right);
  if (right === undefined) return undefined;

  const combined = emitOperation(
    emitter,
    (a: Value, b: Value) => {
      const same = compareText(source, expr.op, a, b, scope);
      if (same !== undefined) return same;

      const operands = scalarOperands(source, expr.op, a, b);
      return operands.ok ? applyBinary(source, expr.op, operands.value[0], operands.value[1]) : operands;
    },
    left,
    right,
  );
  emitter.lines.push(`${result} = ${combined};`, "}");
  return result;
}
