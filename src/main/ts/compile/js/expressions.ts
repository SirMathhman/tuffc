// Writes the JavaScript of an expression. Each value is held in a name of its own as it is found, so later code cannot change
// what an earlier operand read. Undefined for an expression this backend does not write yet.
import { operatorExpansion } from "../../core/semantics/struct-equality.ts";
import { isFnKind, ValueKind } from "../../core/semantics/types/kinds.ts";
import { ExprKind, type BinaryExpr, type BlockExpr, type CallExpr, type Expr, type IdentifierExpr, type IfExpr } from "../../core/syntax/ast.ts";
import { FnMode } from "../../core/syntax/ast-kinds.ts";
import { Operator } from "../../core/syntax/tokenize.ts";
import { emitAccess, emitArray, emitStruct, position } from "./aggregates.ts";
import { isCopied, isHeld } from "./kinds.ts";
import { emitIsPattern, emitMatch } from "./matching.ts";
import { binary, convert, literal } from "./numbers.ts";
import { emitDeref, emitRef } from "./references.ts";
import { fresh, hold, type EmitExpression, type Emitted, type EmitStatements, type Env, type Fn, type Writer } from "./writer.ts";

export function emitExpression(writer: Writer, env: Env, expr: Expr, statements: EmitStatements): Emitted | undefined {
  const emit = (inner: Expr, within: Env = env): Emitted | undefined => emitExpression(writer, within, inner, statements);
  if (expr.kind === ExprKind.Boolean) return { js: `${expr.value}`, kind: ValueKind.Boolean };
  if (expr.kind === ExprKind.Void) return { js: "undefined", kind: ValueKind.Void };
  if (expr.kind === ExprKind.Literal) {
    const kind = writer.types.get(expr);
    const js = typeof kind === "string" ? literal(expr.value, kind) : undefined;
    return kind === undefined || js === undefined ? undefined : { js, kind };
  }
  if (expr.kind === ExprKind.Identifier) {
    const local = expr.local === true ? undefined : env.locals.get(expr.name);
    if (local === undefined) return fnValue(env, expr);

    return hold(writer, isCopied(local.kind) ? `$.copy(${local.name})` : local.name, local.kind);
  }
  if (expr.kind === ExprKind.Not) {
    const operand = emit(expr.operand);
    return operand?.kind === ValueKind.Boolean ? hold(writer, `!${operand.js}`, ValueKind.Boolean) : undefined;
  }
  if (expr.kind === ExprKind.Binary) return emitBinary(writer, expr, emit);
  if (expr.kind === ExprKind.Block) return emitBlock(writer, env, expr, statements);
  if (expr.kind === ExprKind.If) return emitIf(writer, expr, emit);
  if (expr.kind === ExprKind.Call) return emitCall(writer, env, expr, emit);

  const expression: EmitExpression = (within, inside, inner) => emitExpression(within, inside, inner, statements);
  if (expr.kind === ExprKind.Array) return emitArray(writer, env, expr, expression);
  if (expr.kind === ExprKind.Struct) return emitStruct(writer, env, expr, expression);
  if (expr.kind === ExprKind.Match) return emitMatch(writer, env, expr, expression);
  if (expr.kind === ExprKind.IsPattern) return emitIsPattern(writer, env, expr, expression);
  if (expr.kind === ExprKind.Ref) return emitRef(writer, env, expr, expression, (index) => position(writer, env, index, expression));
  if (expr.kind === ExprKind.Deref) return emitDeref(writer, env, expr, expression);
  if (expr.kind === ExprKind.Index || expr.kind === ExprKind.Field) return emitAccess(writer, env, expr, expression);

  return undefined;
}

/** The name of a declared fn read as a value, which is the JavaScript function itself. */
function fnValue(env: Env, expr: IdentifierExpr): Emitted | undefined {
  const fn = expr.local === true ? undefined : env.fns.get(expr.name);
  return fn === undefined ? undefined : { js: fn.name, kind: { params: fn.params, result: fn.result, mode: FnMode.Fn } };
}

type Emit = (expr: Expr, within?: Env) => Emitted | undefined;

function emitBinary(writer: Writer, expr: BinaryExpr, emit: Emit): Emitted | undefined {
  if (operatorExpansion(expr) !== undefined) return undefined;

  const left = emit(expr.left);
  if (left === undefined) return undefined;
  if (expr.op !== Operator.And && expr.op !== Operator.Or) {
    const right = emit(expr.right);
    return right === undefined ? undefined : binary(writer, expr.op, left, right);
  }
  if (left.kind !== ValueKind.Boolean) return undefined;

  // The right side runs only when the left one does not decide the result.
  const result = fresh(writer, "v");
  writer.lines.push(`let ${result} = ${left.js};`, `if (${expr.op === Operator.And ? "" : "!"}${result}) {`);
  const right = emit(expr.right);
  if (right?.kind !== ValueKind.Boolean) return undefined;

  writer.lines.push(`${result} = ${right.js};`, "}");
  return { js: result, kind: ValueKind.Boolean };
}

function emitBlock(writer: Writer, env: Env, expr: BlockExpr, statements: EmitStatements): Emitted | undefined {
  const kind = writer.types.get(expr);
  if (!isHeld(kind)) return undefined;

  const result = fresh(writer, "v");
  // The label is what a yield among the statements leaves.
  writer.lines.push(`let ${result};`, `b${result}: {`);
  const inner = statements(writer, { ...env, yields: { name: result, kind } }, expr.statements);
  if (inner === undefined) return undefined;

  // The result of the block is outside it for a yield, which leaves the block around this one.
  const value = emitExpression(writer, { ...inner, yields: env.yields }, expr.result, statements);
  const typed = value === undefined ? undefined : convert(writer, value, kind);
  if (typed === undefined) return undefined;

  writer.lines.push(`${result} = ${typed.js};`, "}");
  return { js: result, kind };
}

function emitIf(writer: Writer, expr: IfExpr, emit: Emit): Emitted | undefined {
  const kind = writer.types.get(expr);
  const condition = emit(expr.condition);
  if (!isHeld(kind) || condition?.kind !== ValueKind.Boolean) return undefined;

  const result = fresh(writer, "v");
  const branch = (inner: Expr): boolean => {
    const value = emit(inner);
    const typed = value === undefined ? undefined : convert(writer, value, kind);
    if (typed === undefined) return false;

    writer.lines.push(`${result} = ${typed.js};`);
    return true;
  };
  writer.lines.push(`let ${result};`, `if (${condition.js}) {`);
  if (!branch(expr.thenBranch)) return undefined;

  writer.lines.push("} else {");
  if (!branch(expr.elseBranch)) return undefined;

  writer.lines.push("}");
  return { js: result, kind };
}

/** What a call by this name runs: a fn value a local holds, or else a declared fn. */
function callee(env: Env, name: string): Fn | undefined {
  const local = env.locals.get(name);
  if (local === undefined) return env.fns.get(name);

  const { kind } = local;
  return typeof kind !== "string" && isFnKind(kind) && kind.result !== undefined ? { name: local.name, params: kind.params, result: kind.result } : undefined;
}

/** A call of a fn: one step, the arguments in order, a bounded depth, and each argument taking its declared type. */
function emitCall(writer: Writer, env: Env, expr: CallExpr, emit: Emit): Emitted | undefined {
  const plain = expr.receiver === undefined && expr.typeArgs.length === 0 && expr.local !== true;
  const fn = plain ? callee(env, expr.name) : undefined;
  if (fn === undefined || expr.args.length !== fn.params.length) return undefined;

  writer.lines.push("$.step();");
  const values: Emitted[] = [];
  for (const argument of expr.args) {
    const value = emit(argument);
    if (value === undefined) return undefined;

    values.push(value);
  }

  writer.lines.push("$.enter();");
  const inputs: string[] = [];
  for (const [index, value] of values.entries()) {
    const wanted = fn.params[index];
    const typed = wanted === undefined ? undefined : convert(writer, value, wanted);
    if (typed === undefined) return undefined;

    inputs.push(typed.js);
  }

  const result = hold(writer, `${fn.name}(${inputs.join(", ")})`, fn.result);
  writer.lines.push("$.leave();");
  return result;
}
