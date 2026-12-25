// Writes the JavaScript of statements.
import { adoptedKind } from "../../core/semantics/state/adoption.ts";
import { isArrayKind, isStructKind, ownedChainOf, ValueKind, withOwnedChain, type Kind } from "../../core/semantics/types/base/kinds.ts";
import { droppedBy } from "../../core/semantics/types/drop-keys.ts";
import { exportedMembers } from "../../core/semantics/state/export-members.ts";
import { isPlace } from "../../core/syntax/base/access.ts";
import { sameChain, storedChain } from "../../core/syntax/types/owned-chain.ts";
import { declaredNames, lastUse } from "../../core/semantics/drop/last-use.ts";
import { ExprKind, StatementKind, type Expr, type FnStatement, type IfStatement, type LetStatement, type NamespaceStatement, type Statement, type WhileStatement } from "../../core/syntax/base/ast.ts";
import { emitAssignElement, emitFor, typed } from "./data/aggregates.ts";
import { emitFn, nameAhead } from "./items/functions.ts";
import { declareGeneric, declareGenericDrop } from "./items/generics.ts";
import { emitModuleLet } from "./items/modules.ts";
import { annotated } from "./base/kinds.ts";
import { boundKind, typeIn } from "./base/bound.ts";
import { emitLetPattern } from "./data/matching.ts";
import { emitAssignDeref } from "./data/references.ts";
import { convert } from "./data/numbers.ts";
import { emitDrop, emitDue, emitLeaving, needsDrop, own } from "./base/drops.ts";
import { runStarting } from "../../core/semantics/functions/recursion.ts";
import { declare, fresh, hold, type EmitExpression, type EmitStatements, type Env, type Fn, type Frame, type Local, type Writer } from "./base/writer.ts";

/** Emits statements in order. The names they leave are those of env and of the lets and fns among them. */
export function emitStatements(writer: Writer, env: Env, statements: readonly Statement[], expression: EmitExpression, result: Expr = NO_RESULT, after?: (index: number, env: Env) => void): Env | undefined {
  // The names these statements declare, which the caller ends with emitDue after the result of the block.
  const frame: Frame = [];
  let current: Env = { ...env, frames: [...env.frames, frame] };
  for (const [index, stmt] of statements.entries()) {
    const hoisted = emitAhead(writer, current, stmt, expression);
    if (hoisted === undefined) return undefined;

    const next = emitStatement(writer, hoisted, stmt, expression);
    if (next === undefined) return undefined;

    current = next;
    showToAhead(writer, stmt, current);
    for (const name of declaredNames(stmt)) {
      const local = current.locals.get(name);
      if (local !== undefined) current = { ...current, locals: new Map(current.locals).set(name, own(writer, current.drops, frame, local, lastUse(name, statements, index, result))) };
    }

    emitDue(writer, frame, index);
    after?.(index, current);
  }

  return current;
}

const NO_RESULT: Expr = { kind: ExprKind.Void };

function emitStatement(writer: Writer, env: Env, stmt: Statement, expression: EmitExpression): Env | undefined {
  if (stmt.kind === StatementKind.Let) return emitLet(writer, env, stmt, expression);
  // A method is written at the first call of it, and a contract's promise says nothing to run.
  if (stmt.kind === StatementKind.OutFn || stmt.kind === StatementKind.Satisfies) return env;
  if (stmt.kind === StatementKind.Namespace) return emitNamespace(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.Expression) return emitDiscarded(writer, env, stmt.value, expression);
  if (stmt.kind === StatementKind.Block) return emitScoped(writer, env, stmt.statements, expression) ? env : undefined;
  if (stmt.kind === StatementKind.If) return emitIf(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.While) return emitWhile(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.Fn) return emitDeclared(writer, env, stmt, expression);
  // this.x = value is the assignment of the name x.
  if (stmt.kind === StatementKind.AssignElement && stmt.path.length === 0) return emitStatement(writer, env, { kind: StatementKind.Assign, name: stmt.name, value: stmt.value }, expression);
  if (stmt.kind === StatementKind.AssignElement) return emitAssignElement(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.LetPattern) return stmt.pattern.module === true ? emitModuleLet(writer, env, stmt, expression) : emitLetPattern(writer, env, stmt, expression);
  if (stmt.kind === StatementKind.AssignDeref) return emitAssignDeref(writer, env, stmt, expression, (old, value, wanted) => {
    const given = convert(writer, value, wanted);
    return given === undefined ? undefined : given.js;
  });
  if (stmt.kind === StatementKind.For) {
    const statements: EmitStatements = (within, inside, list, result) => emitStatements(within, inside, list, expression, result);
    return emitFor(writer, env, stmt, expression, statements);
  }
  if (stmt.kind === StatementKind.Assign) {
    const local = env.locals.get(stmt.name);
    const value = local === undefined ? undefined : typed(writer, env, stmt.value, local.kind, expression);
    if (local === undefined || value === undefined) return undefined;

    const given = hold(writer, value.js, value.kind);
    if (needsDrop(env.drops, local.kind)) {
      // The old value is dropped before the new one is stored, unless a move has taken it out of the name.
      writer.lines.push(local.moved === undefined ? "{" : `if (!${local.moved}) {`);
      emitDrop(writer, env.drops, local.name, local.kind);
      writer.lines.push("}", ...(local.moved === undefined ? [] : [`${local.moved} = false;`]));
    }

    writer.lines.push(`${local.name} = ${given.js};`);
    return env;
  }
  if (stmt.kind === StatementKind.Return) {
    const value = env.returns === undefined ? undefined : typed(writer, env, stmt.value, env.returns, expression);
    if (value === undefined) return undefined;

    emitLeaving(writer, env, env.fnDepth);
    writer.lines.push("return " + value.js + ";");
    return env;
  }
  if (stmt.kind === StatementKind.Break || stmt.kind === StatementKind.Continue) {
    if (env.loop === undefined) return undefined;

    emitLeaving(writer, env, env.loop.depth);
    writer.lines.push(`${stmt.kind} ${env.loop.label};`);
    return env;
  }
  if (stmt.kind === StatementKind.Yield) {
    const target = env.yields;
    const value = target === undefined ? undefined : typed(writer, env, stmt.value, target.kind, expression);
    if (target === undefined || value === undefined) return undefined;

    writer.lines.push(`${target.name} = ${value.js};`);
    emitLeaving(writer, env, target.depth);
    writer.lines.push(`break b${target.name};`);
    return env;
  }

  return undefined;
}

/** An expression statement, whose value ends with it when no name holds it. */
function emitDiscarded(writer: Writer, env: Env, expr: Expr, expression: EmitExpression): Env | undefined {
  const value = expression(writer, env, expr);
  if (value === undefined) return undefined;
  if (!isPlace(expr)) emitDrop(writer, env.drops, value.js, value.kind);

  return env;
}

/** The env at the start of a run, in which the fns called ahead of their place are declared. */
function emitAhead(writer: Writer, env: Env, first: Statement, expression: EmitExpression): Env | undefined {
  const run = runStarting(first);
  if (run === undefined || run.ahead.length === 0) return env;

  const plain = run.ahead.filter((stmt) => stmt.typeParams.length === 0);
  const named = nameAhead(writer, env, plain);
  if (named === undefined) return undefined;

  // The generic ones share one map, so an instance of one can ask for an instance of any.
  const fns = new Map(named.fns);
  const shared: Env = { ...named, fns };
  for (const stmt of run.ahead) {
    if (stmt.typeParams.length === 0) continue;

    const declared = declareGeneric(writer, shared, stmt, expression).fns.get(stmt.name);
    if (declared !== undefined) fns.set(stmt.name, declared);

    writer.hoistedGenerics.add(stmt);
  }
  for (const member of run.members) writer.aheadViews.set(member, fns);

  return shared;
}

/** Lets the generic fns declared ahead of their place call a fn of their run once it is declared. */
function showToAhead(writer: Writer, stmt: Statement, env: Env): void {
  if (stmt.kind !== StatementKind.Fn) return;

  const fn = env.fns.get(stmt.name);
  if (fn !== undefined) writer.aheadViews.get(stmt)?.set(stmt.name, fn);
}

/** A fn declaration. A generic fn is written when it is used, and so is a method value of a program with drops. */
function emitDeclared(writer: Writer, env: Env, stmt: FnStatement, expression: EmitExpression): Env | undefined {
  const dropped = droppedBy(stmt);
  if (writer.hoistedGenerics.has(stmt)) return env;
  if (stmt.typeParams.length > 0) return dropped === undefined ? declareGeneric(writer, env, stmt, expression) : declareGenericDrop(writer, env, stmt, dropped, expression);
  // A method value is declared with its struct, ahead of any drop of the struct, which its caller sees.
  if (stmt.methodValue === true && writer.hasDrops) return declareGeneric(writer, env, stmt, expression, true);

  return emitFn(writer, env, stmt, expression);
}

/** A namespace runs its statements, and each member it exports is then seen under its path. */
function emitNamespace(writer: Writer, env: Env, stmt: NamespaceStatement, expression: EmitExpression): Env | undefined {
  const inner = emitStatements(writer, env, stmt.statements, expression);
  if (inner === undefined) return undefined;

  const fns = new Map(env.fns);
  const locals = new Map(env.locals);
  for (const member of exportedMembers(stmt)) {
    const fn = inner.fns.get(member.name);
    const local = inner.locals.get(member.name);
    if (member.isFn && fn !== undefined) fns.set(member.path, fn);
    if (!member.isFn && local !== undefined) locals.set(member.path, local);
  }

  return { ...env, fns, locals };
}

function emitScoped(writer: Writer, env: Env, statements: readonly Statement[], expression: EmitExpression): boolean {
  writer.lines.push("{");
  const inner = emitStatements(writer, env, statements, expression);
  if (inner !== undefined) emitLeaving(writer, inner, env.frames.length);

  writer.lines.push("}");
  return inner !== undefined;
}

function emitLet(writer: Writer, env: Env, stmt: LetStatement, expression: EmitExpression): Env | undefined {
  const value = expression(writer, env, stmt.value);
  if (value === undefined) return undefined;

  // A plain-number let without a type takes the sized type the checker found for it.
  const found = adoptedKind(stmt);
  // Inside an instance of a generic the adopted type may be a parameter.
  const adopted = found === undefined ? undefined : boundKind(found, writer.bindings);

  const wanted = stmt.annotation !== undefined ? annotated(typeIn(writer, stmt.annotation)) : adopted === undefined ? value.kind : typeof adopted === "string" ? adopted : undefined;
  const held = wanted === undefined ? undefined : convert(writer, value, keptOwned(wanted, value.kind));
  if (held === undefined) return undefined;

  const local = declare(writer, stmt.name, held.js, held.kind, stmt.mutable);
  linkModules(writer, env, local);
  return { ...env, locals: new Map(env.locals).set(stmt.name, local) };
}

/**
 * Keeps with a module's value the modules that its methods call, which are the ones in scope where it is built. The key of
 * each starts with &, which no field's name does.
 */
function linkModules(writer: Writer, env: Env, local: Local): void {
  const { kind } = local;
  if (typeof kind === "string" || !isStructKind(kind) || kind.struct.module !== true) return;

  const kinds = new Map<string, Kind>();
  for (const touch of (kind.struct.methods ?? []).flatMap((method) => method.modules ?? [])) {
    const module = touch.direct && !kinds.has(touch.name) ? env.locals.get(touch.name) : undefined;
    if (module === undefined) continue;

    kinds.set(touch.name, module.kind);
    writer.lines.push(`${local.name}[${JSON.stringify(`&${touch.name}`)}] = ${module.name};`);
  }

  writer.moduleKinds.set(kind.struct.id, kinds);
}

/** The type a let gives, with the owned types of its value, which the value keeps. */
function keptOwned(wanted: Kind, held: Kind): Kind {
  if (typeof wanted === "string" || (!isArrayKind(wanted) && !isStructKind(wanted))) return wanted;

  const chain = storedChain(ownedChainOf(wanted), ownedChainOf(held));
  return sameChain(chain, ownedChainOf(wanted)) ? wanted : withOwnedChain(wanted, chain);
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
  const label = fresh(writer, "w");
  writer.lines.push(`${label}: for (;;) {`);
  const condition = expression(writer, env, stmt.condition);
  if (condition?.kind !== ValueKind.Boolean) return undefined;

  writer.lines.push(`if (!${condition.js}) break;`);
  if (!emitScoped(writer, { ...env, loop: { label, depth: env.frames.length } }, stmt.body, expression)) return undefined;

  writer.lines.push("}");
  return env;
}
