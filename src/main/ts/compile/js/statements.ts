// Writes the JavaScript of statements. Each one spends a step before it runs, as in the interpreter.
import { adoptedKind } from "../../core/semantics/adoption.ts";
import { ValueKind, type Kind } from "../../core/semantics/types/kinds.ts";
import { StatementKind, type IfStatement, type LetStatement, type Statement, type WhileStatement } from "../../core/syntax/ast.ts";
import { emitAssignElement, emitFor, stored, typed } from "./data/aggregates.ts";
import { emitFn } from "./items/functions.ts";
import { annotated } from "./base/kinds.ts";
import { emitLetPattern } from "./data/matching.ts";
import { emitAssignDeref } from "./data/references.ts";
import { convert } from "./data/numbers.ts";
import { declare, fresh, type EmitExpression, type EmitStatements, type Env, type Writer } from "./base/writer.ts";

/** Emits statements in order. The names they leave are those of env and of the lets and fns among them. */
export function emitStatements(writer: Writer, env: Env, statements: readonly Statement[], expression: EmitExpression): Env | undefined {
  let current = env;
  for (const stmt of statements) {
    writer.lines.push("$.step();");
    const next = emitStatement(writer, current, stmt, expression);
    if (next === undefined) return undefined;

    current = next;
  }

  return current;
}

function emitStatement(writer: Writer, env: Env, stmt: Statement, expression: EmitExpression): Env | undefined {
  if (stmt.kind === StatementKind.Let) return emitLet(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.Expression) return expression(writer, env, stmt.value) === undefined ? undefined : env;
  if (stmt.kind === StatementKind.Block) return emitScoped(writer, env, stmt.statements, expression) ? env : undefined;
  if (stmt.kind === StatementKind.If) return emitIf(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.While) return emitWhile(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.Fn) return emitFn(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.AssignElement) return emitAssignElement(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.LetPattern) return emitLetPattern(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.AssignDeref) return emitAssignDeref(writer, env, stmt, expression, (old, value, wanted) => {
    const given = convert(writer, value, wanted);
    return given === undefined ? undefined : stored(old, given);
  });
  if (stmt.kind === StatementKind.For) {
    const statements: EmitStatements = (within, inside, list) => emitStatements(within, inside, list, expression);
    return emitFor(writer, env, stmt, expression, statements);
  }
  if (stmt.kind === StatementKind.Assign) {
    const local = env.locals.get(stmt.name);
    const value = local === undefined ? undefined : typed(writer, env, stmt.value, local.kind, expression);
    if (local === undefined || value === undefined) return undefined;

    writer.lines.push(`${local.name} = ${stored(local.name, value)};`);
    return env;
  }
  if (stmt.kind === StatementKind.Return) {
    const value = env.returns === undefined ? undefined : typed(writer, env, stmt.value, env.returns, expression);
    if (value === undefined) return undefined;

    writer.lines.push("return " + value.js + ";");
    return env;
  }
  if (stmt.kind === StatementKind.Yield) {
    const target = env.yields;
    const value = target === undefined ? undefined : typed(writer, env, stmt.value, target.kind, expression);
    if (target === undefined || value === undefined) return undefined;

    writer.lines.push(`${target.name} = ${value.js};`, `break b${target.name};`);
    return env;
  }

  return undefined;
}

function emitScoped(writer: Writer, env: Env, statements: readonly Statement[], expression: EmitExpression): boolean {
  writer.lines.push("{");
  const inner = emitStatements(writer, env, statements, expression);
  writer.lines.push("}");
  return inner !== undefined;
}

function emitLet(writer: Writer, env: Env, stmt: LetStatement, expression: EmitExpression): Env | undefined {
  const value = expression(writer, env, stmt.value);
  if (value === undefined) return undefined;

  // A plain-number let without a type takes the sized type the checker found for it.
  const adopted = adoptedKind(stmt);
  const wanted = stmt.annotation !== undefined ? annotated(stmt.annotation) : adopted === undefined ? value.kind : typeof adopted === "string" ? adopted : undefined;
  const held = wanted === undefined ? undefined : convert(writer, value, wanted);
  if (held === undefined) return undefined;

  return { ...env, locals: new Map(env.locals).set(stmt.name, declare(writer, stmt.name, held.js, held.kind, stmt.mutable)) };
}

function emitIf(writer: Writer, env: Env, stmt: IfStatement, expression: EmitExpression): Env | undefined {
  const condition = expression(writer, env, stmt.condition);
  if (condition?.kind !== ValueKind.Boolean) return undefined;

  writer.lines.push(`if (${condition.js})`);
  if (!emitScoped(writer, env, stmt.thenBranch, expression)) return undefined;

  writer.lines.push("else");
  return emitScoped(writer, env, stmt.elseBranch ?? [], expression) ? env : undefined;
}

function emitWhile(writer: Writer, env: Env, stmt: WhileStatement, expression: EmitExpression): Env | undefined {
  const runs = fresh(writer, "n");
  writer.lines.push(`for (let ${runs} = 0; ; ${runs} += 1) {`);
  const condition = expression(writer, env, stmt.condition);
  if (condition?.kind !== ValueKind.Boolean) return undefined;

  writer.lines.push(`if (!${condition.js}) break;`, `$.loop(${runs});`);
  if (!emitScoped(writer, env, stmt.body, expression)) return undefined;

  writer.lines.push("}");
  return env;
}
