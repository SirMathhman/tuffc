// Writes the JavaScript of an expression. Each value is held in a name of its own as it is found, so later code cannot change
// what an earlier operand read. Undefined for an expression that is not written.
import { plainRange } from "../../core/semantics/types/base/plain.ts";
import { provenSafe } from "../../core/semantics/calls/refinement/range.ts";
import { operatorExpansion } from "../../core/semantics/state/struct-equality.ts";
import { movedReads } from "../../core/semantics/types/move-reads.ts";
import { isFresh } from "../../core/syntax/base/access.ts";
import { ARGS, argsKind, isRefKind, isText, textKind, ValueKind } from "../../core/semantics/types/base/kinds.ts";
import { ExprKind, type BinaryExpr, type BlockExpr, type Expr, type IfExpr, type LiteralExpr } from "../../core/syntax/base/ast.ts";
import { Operator } from "../../core/syntax/base/tokenize.ts";
import { emitAccess, emitArray, emitStruct, position } from "./data/aggregates.ts";
import { emitMethodCall, emitThis, isMethodCall } from "./items/methods.ts";
import { emitCall, emitLambda, fnValue } from "./items/functions.ts";
import { emitContractCall, emitContractObject, isContractCall } from "./items/contracts.ts";
import { emitHost } from "./items/externs.ts";
import { emitDrop, emitLeaving } from "./base/drops.ts";
import { isCopied, isHeld } from "./base/kinds.ts";
import { emitIsPattern, emitMatch } from "./data/matching.ts";
import { typedLiteralKind } from "../../core/semantics/types/type-test.ts";
import { binary, convert, literal } from "./data/numbers.ts";
import { isTest, narrowed } from "./data/unions.ts";
import { emitDeref, emitRef, followed } from "./data/references.ts";
import { referenceJs, CHECKED_DEREF, CHECKED_NOT, fresh, hold, type EmitExpression, type Emitted, type EmitStatements, type Env, type Writer } from "./base/writer.ts";

export function emitExpression(writer: Writer, env: Env, expr: Expr, statements: EmitStatements): Emitted | undefined {
  const value = emitForm(writer, env, expr, statements);
  const range = plainRange(expr);
  return value === undefined || value.kind !== ValueKind.Number || range === undefined ? value : { ...value, range };
}

/** The JavaScript of one expression, without the range of a plain number, which emitExpression adds. */
function emitForm(writer: Writer, env: Env, expr: Expr, statements: EmitStatements): Emitted | undefined {
  const emit = (inner: Expr, within: Env = env): Emitted | undefined => emitExpression(writer, within, inner, statements);
  if (expr.kind === ExprKind.Boolean) return { js: `${expr.value}`, kind: ValueKind.Boolean };
  if (expr.kind === ExprKind.Host) return emitHost(writer, env, expr);
  if (expr.kind === ExprKind.Void) return { js: "undefined", kind: ValueKind.Void };
  if (expr.kind === ExprKind.Text) return hold(writer, referenceJs(`[[${expr.bytes.join(", ")}]]`, 0), textKind(expr.bytes.length));
  if (expr.kind === ExprKind.Literal) return emitLiteral(writer, expr);
  if (expr.kind === ExprKind.Identifier) {
    const local = env.locals.get(expr.name);
    if (local === undefined) return expr.name === ARGS && expr.local !== true && !env.fns.has(ARGS) ? { js: "$.args", kind: argsKind() } : fnValue(writer, env, expr);

    const value = hold(writer, isCopied(local.kind) ? `$.copy(${local.name})` : local.name, local.kind);
    if (local.moved !== undefined && movedReads.has(expr)) writer.lines.push(`${local.moved} = true;`);

    return narrowed(writer, expr, value);
  }
  if (expr.kind === ExprKind.Not) {
    const operand = emit(expr.operand);
    if (operand === undefined) return undefined;
    if (operand.kind === ValueKind.Boolean) return hold(writer, `!${operand.js}`, ValueKind.Boolean);

    // A ! on a reference is refused before the run, so the compiler is not asked to write it.
    if (typeof operand.kind !== "string" && isRefKind(operand.kind)) {
      writer.refusal = CHECKED_DEREF;
      return undefined;
    }

    // A ! on a value that is not a boolean is refused before the run, so the compiler is not asked to write it.
    writer.refusal = CHECKED_NOT;
    return undefined;
  }
  if (expr.kind === ExprKind.Binary) return emitBinary(writer, expr, emit);
  if (expr.kind === ExprKind.Block) return emitBlock(writer, env, expr, statements);
  if (expr.kind === ExprKind.If) return emitIf(writer, expr, emit);
  if (expr.kind === ExprKind.ThisScope) return emitThis(writer, env, expr);
  if (expr.kind === ExprKind.Call && isContractCall(writer, env, expr)) return emitContractCall(writer, env, expr, (within, inside, inner) => emitExpression(within, inside, inner, statements));
  if (expr.kind === ExprKind.Call && isMethodCall(env, expr)) return emitMethodCall(writer, env, expr, (within, inside, inner) => emitExpression(within, inside, inner, statements));
  if (expr.kind === ExprKind.Call) return emitCall(writer, env, expr, emit);

  const expression: EmitExpression = (within, inside, inner) => emitExpression(within, inside, inner, statements);
  if (expr.kind === ExprKind.ContractObject) return emitContractObject(writer, env, expr, expression);
  if (expr.kind === ExprKind.Array) return emitArray(writer, env, expr, expression);
  if (expr.kind === ExprKind.Struct) return emitStruct(writer, env, expr, expression);
  if (expr.kind === ExprKind.Match) return emitMatch(writer, env, expr, expression);
  // A new value that only a pattern test reads ends with the test, which is not written for one with a drop.
  if (expr.kind === ExprKind.IsPattern && isFresh(expr.operand) && env.drops.size > 0) return undefined;
  if (expr.kind === ExprKind.Is) {
    const operand = emit(expr.operand);
    const test = operand === undefined ? undefined : isTest(writer, operand, expr.type);
    if (operand === undefined || test === undefined) return undefined;

    const result = hold(writer, test, ValueKind.Boolean);
    // A new value that only the test reads ends with it.
    if (isFresh(expr.operand)) emitDrop(writer, env.drops, operand.js, operand.kind);

    return result;
  }
  if (expr.kind === ExprKind.IsPattern) return emitIsPattern(writer, env, expr, expression);
  if (expr.kind === ExprKind.Ref) return emitRef(writer, env, expr, expression, (index) => position(writer, env, index, expression));
  if (expr.kind === ExprKind.Deref) return emitDeref(writer, env, expr, expression);
  if (expr.kind === ExprKind.Lambda) return emitLambda(writer, env, expr, expression);
  if (expr.kind === ExprKind.Index || expr.kind === ExprKind.Field) return emitAccess(writer, env, expr, expression);

  return undefined;
}

/** A literal of the type it has here, or else the one the check adopted for it. A plain one too large fails when it is read. */
function emitLiteral(writer: Writer, expr: LiteralExpr): Emitted | undefined {
  const kind = writer.types.get(expr);
  if (typeof kind !== "string") return undefined;

  const js = literal(expr.value, kind);
  if (js !== undefined) return { js, kind };

  const adopted = typedLiteralKind(expr);
  const typed = adopted === undefined ? undefined : literal(expr.value, adopted);
  if (adopted !== undefined && typed !== undefined) return { js: typed, kind: adopted };

  return kind === ValueKind.Number ? hold(writer, `$.safe(${expr.value})`, kind) : undefined;
}

type Emit = (expr: Expr, within?: Env) => Emitted | undefined;

function emitBinary(writer: Writer, expr: BinaryExpr, emit: Emit): Emitted | undefined {
  // The check reads some operators as another expression, such as the call of a struct's eq.
  const expansion = operatorExpansion(expr);
  if (expansion !== undefined) return emit(expansion);

  const left = emit(expr.left);
  if (left === undefined) return undefined;
  if (expr.op !== Operator.And && expr.op !== Operator.Or) {
    const right = emit(expr.right);
    if (right === undefined) return undefined;

    return isText(left.kind) ? compareText(writer, expr.op, left, right) : binary(writer, expr.op, left, right, provenSafe(expr));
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

/** == and != of two strings compare their bytes, seen through any references. */
function compareText(writer: Writer, op: Operator, left: Emitted, right: Emitted): Emitted | undefined {
  if ((op !== Operator.Equal && op !== Operator.NotEqual) || !isText(right.kind)) return undefined;

  const bytes = [left, right].map((side) => {
    let value: Emitted | undefined = side;
    while (value !== undefined && typeof value.kind !== "string" && isRefKind(value.kind)) value = followed(writer, value);

    return value?.js;
  });
  return bytes.includes(undefined) ? undefined : hold(writer, `${op === Operator.Equal ? "" : "!"}$.sameText(${bytes.join(", ")})`, ValueKind.Boolean);
}

function emitBlock(writer: Writer, env: Env, expr: BlockExpr, statements: EmitStatements): Emitted | undefined {
  // A branch that can never run is not checked, so it has no type: it takes that of its result.
  const kind = writer.types.get(expr);
  if (kind !== undefined && !isHeld(kind)) return undefined;

  const result = fresh(writer, "v");
  // The label is what a yield among the statements leaves.
  writer.lines.push(`let ${result};`, `b${result}: {`);
  const yields = kind === undefined ? undefined : { name: result, kind, depth: env.frames.length };
  const inner = statements(writer, { ...env, yields }, expr.statements, expr.result);
  if (inner === undefined) return undefined;

  // The result of the block is outside it for a yield, which leaves the block around this one.
  const value = emitExpression(writer, { ...inner, yields: env.yields }, expr.result, statements);
  const typed = value === undefined ? undefined : convert(writer, value, kind ?? value.kind);
  if (typed === undefined) return undefined;

  writer.lines.push(`${result} = ${typed.js};`);
  emitLeaving(writer, inner, env.frames.length);
  writer.lines.push("}");
  return { js: result, kind: typed.kind };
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
