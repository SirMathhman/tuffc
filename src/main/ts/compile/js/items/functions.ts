// Writes the JavaScript of fns and closures, which are JavaScript functions, and of the calls of them.
import { movedReads } from "../../../core/semantics/types/move-reads.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { typeArgsOf } from "../../../core/semantics/calls/infer-type-args.ts";
import { typeIn } from "../base/bound.ts";
import { eqStructOf, structEqKey } from "../../../core/semantics/state/struct-equality.ts";
import { droppedBy } from "../../../core/semantics/types/drop-keys.ts";
import { isFnKind, isRefKind, isStructKind, type Kind } from "../../../core/semantics/types/base/kinds.ts";
import { ExprKind, TypeKind, type CallExpr, type Expr, type FnStatement, type IdentifierExpr, type LambdaExpr } from "../../../core/syntax/base/ast.ts";
import { FnMode } from "../../../core/syntax/nodes/ast-kinds.ts";
import { bindHost } from "./externs.ts";
import { labelled } from "./methods.ts";
import { annotated, isHeld, resultKind } from "../base/kinds.ts";
import { convert } from "../data/numbers.ts";
import { emitDue, holding, needsDrop, own, structKey } from "../base/drops.ts";
import { declare, fresh, hold, type EmitExpression, type Emitted, type Env, type Fn, type Frame, type Writer } from "../base/writer.ts";

/** The kinds that a call of a fn takes and gives. */
interface Shape {
  readonly params: readonly Kind[];
  readonly result: Kind;
}

/** A struct that a struct-fn builds, under the name of the type the fn declares. */
function named(built: Kind, declared: Kind | undefined): Kind {
  if (declared === undefined || typeof built === "string" || typeof declared === "string" || !isStructKind(built) || !isStructKind(declared)) return built;

  return { ...built, struct: { ...built.struct, name: declared.struct.name, id: declared.struct.id } };
}

/**
 * Emits a fn as a JavaScript function, whose body sees the names declared before it, and its run when it is called ahead. A method, a generic
 * fn, and a fn that drops are not written yet.
 */
export function emitFn(writer: Writer, env: Env, stmt: FnStatement, expression: EmitExpression, instance = false, named?: (fn: Fn) => void): Env | undefined {
  const held = writer.lets;
  writer.lets = instance ? writer.bindings : new Map();
  const written = writeFn(writer, env, stmt, expression, named);
  writer.lets = held;
  return written;
}

/** What a call of a fn needs: the kinds of its parameters and of its result. Undefined when one is not written yet. */
function shapeOf(writer: Writer, stmt: FnStatement): Shape | undefined {
  // A generic struct-fn gives the struct its body builds, which is the struct of this instance.
  const built = stmt.thisResult === true && writer.bindings.size > 0 ? writer.types.get(stmt.body) : undefined;
  const result = isHeld(built) ? named(built, resultKind(writer, stmt)) : resultKind(writer, stmt);
  const params: Kind[] = [];
  for (const param of stmt.params) {
    const kind = annotated(typeIn(writer, param.type));
    if (kind === undefined) return undefined;

    params.push(kind);
  }

  return result === undefined ? undefined : { params, result };
}

/** The fns written already named, because a fn of their run calls them ahead of their place. */
const namedAhead = new WeakMap<FnStatement, Fn>();

/** The env in which the fns that are called ahead of their place have the names that they are then written under. */
export function nameAhead(writer: Writer, env: Env, ahead: readonly FnStatement[]): Env | undefined {
  const fns = new Map(env.fns);
  for (const stmt of ahead) {
    const shape = shapeOf(writer, stmt);
    if (shape === undefined) return undefined;

    const fn: Fn = { name: fresh(writer, "f"), params: shape.params, result: shape.result };
    namedAhead.set(stmt, fn);
    fns.set(stmt.name, fn);
  }

  return { ...env, fns };
}

function writeFn(writer: Writer, env: Env, stmt: FnStatement, expression: EmitExpression, onNamed?: (fn: Fn) => void): Env | undefined {
  if (stmt.typeParams.length > 0) return undefined;

  const dropped = droppedBy(stmt);
  const shape = shapeOf(writer, stmt);
  if (shape === undefined) return undefined;

  const { params, result } = shape;
  const locals = new Map(env.locals);
  const names = stmt.params.map(() => fresh(writer, "a"));

  // An extern fn is the host function itself, unless it has a value to drop after the call.
  // A &Str is converted to a JS string on the way, and a &global Str result is converted back, so an extern fn with either is a fn
  // that makes the call.
  if (stmt.body.kind === ExprKind.Host && stmt.body.texts.length === 0 && stmt.body.lists.length === 0 && !stmt.body.global && dropped === undefined && !params.some((param) => needsDrop(env.drops, param))) {
    return { ...env, fns: new Map(env.fns).set(stmt.name, { name: bindHost(writer, stmt.body), params, result }) };
  }

  const fn: Fn = namedAhead.get(stmt) ?? { name: fresh(writer, "f"), params, result, inferred: stmt.returnType.kind === TypeKind.Inferred };
  onNamed?.(fn);
  writer.lines.push(`const ${fn.name} = (${names.join(", ")}) => {`);
  // A fn owns what it takes by value and drops it when it ends. A drop does not: it ends the value it is given.
  const frame: Frame = [];
  for (const [index, param] of stmt.params.entries()) {
    const kind = params[index];
    const name = names[index];
    if (kind === undefined || name === undefined) continue;

    const local = declare(writer, param.name, name, kind, false);
    locals.set(param.name, dropped === undefined ? own(writer, env.drops, frame, local, 0, writer.consumers.has(stmt.name)) : local);
  }

  const inside: Env = { locals, fns: env.fns, returns: result, drops: env.drops, frames: [...env.frames, frame], fnDepth: env.frames.length };
  const body = expression(writer, inside, stmt.body);
  const value = body === undefined ? undefined : convert(writer, stmt.thisResult === true ? labelled(body, result) : body, result);
  if (value === undefined) return undefined;

  emitDue(writer, frame);
  writer.lines.push("return " + value.js + ";", "};");
  const fns = new Map(env.fns).set(stmt.name, fn);
  // The eq of a struct is also kept under the struct, which == calls.
  const compared = eqStructOf(stmt.name, stmt.params, stmt.typeParams);
  if (compared !== undefined) fns.set(structEqKey(compared), fn);

  const [taken] = params;
  if (dropped === undefined || taken === undefined) return { ...env, fns };

  const key = stmt.drops === undefined ? structKey(dropped) : dropped;
  const drops = new Map(env.drops).set(key, { name: fn.name, kind: taken });
  if (stmt.drops !== undefined) writer.ownedDrops.set(dropped, fn.name);

  return { ...env, fns, drops };
}

/**
 * Emits a closure as a JavaScript function, which reads and writes the names around it as they are. Its types are those the
 * check gave it, which covers a parameter written without one.
 */
export function emitLambda(writer: Writer, env: Env, expr: LambdaExpr, expression: EmitExpression): Emitted | undefined {
  const kind = writer.types.get(expr);
  if (!isHeld(kind) || typeof kind === "string" || !isFnKind(kind) || kind.result === undefined) return undefined;

  const locals = new Map(env.locals);
  const names = expr.params.map(() => fresh(writer, "a"));
  const name = fresh(writer, "f");
  writer.lines.push(`const ${name} = (${names.join(", ")}) => {`);
  const frame: Frame = [];
  for (const [index, param] of expr.params.entries()) {
    const wanted = kind.params[index];
    const given = names[index];
    if (wanted !== undefined && given !== undefined) locals.set(param.name, own(writer, env.drops, frame, declare(writer, param.name, given, wanted, false), 0));
  }

  const value = expression(writer, { locals, fns: env.fns, drops: env.drops, frames: [...env.frames, frame], fnDepth: env.frames.length }, expr.body);
  const typed = value === undefined ? undefined : convert(writer, value, kind.result);
  if (typed === undefined) return undefined;

  emitDue(writer, frame);
  writer.lines.push("return " + typed.js + ";", "};");
  if (expr.result === undefined) writer.unannotated.add(kind);

  return { js: name, kind };
}

/** The name of a declared fn read as a value, which is the JavaScript function itself. */
export function fnValue(writer: Writer, env: Env, expr: IdentifierExpr): Emitted | undefined {
  const named = expr.local === true ? undefined : env.fns.get(expr.name);
  const fn = named?.deferred === true ? named.instance?.([], env.drops) : named;
  if (fn === undefined || fn.instance !== undefined) return undefined;

  // The check knows which names the fn writes, which gives the value its mode.
  const checked = writer.types.get(expr);
  const mode = checked !== undefined && typeof checked !== "string" && isFnKind(checked) ? checked.mode : FnMode.Fn;
  const kind = { params: fn.params, result: fn.result, mode };
  if (fn.inferred === true) writer.unannotated.add(kind);

  return { js: fn.name, kind };
}

/** What a call by this name runs: a fn value a local holds, or else a declared fn. */
function callee(env: Env, name: string): Fn | undefined {
  const local = env.locals.get(name);
  if (local === undefined) return env.fns.get(name);

  const { kind } = local;
  // A name that holds no fn does not hide the fn declared by that name.
  if (typeof kind === "string" || !isFnKind(kind)) return env.fns.get(name);

  return kind.result === undefined ? undefined : { name: local.name, params: kind.params, result: kind.result };
}

/**
 * The arguments of a call. NAME.f(...) is f(NAME, ...), or f(&NAME, ...) when f takes a reference. A method of a struct, and
 * a receiver that is itself a reference, are not written yet.
 */
function argumentsOf(env: Env, expr: CallExpr, fn: Fn): readonly Expr[] | undefined {
  const { receiver } = expr;
  if (receiver === undefined) return expr.args;

  const held = env.locals.get(receiver)?.kind;
  const [first] = fn.params;
  if (held === undefined || first === undefined || (typeof held !== "string" && isRefKind(held))) return undefined;

  const self: Expr = typeof first !== "string" && isRefKind(first) ? { kind: ExprKind.Ref, name: receiver, indexes: [], writable: first.writable } : { kind: ExprKind.Identifier, name: receiver, alias: false };
  return [self, ...expr.args];
}

/** A call of a fn: the arguments in order, and each argument taking its declared type. */
export function emitCall(writer: Writer, env: Env, expr: CallExpr, emit: (expr: Expr, within: Env) => Emitted | undefined): Emitted | undefined {
  const named = expr.receiver === undefined ? callee(env, expr.name) : env.fns.get(expr.name);
  const fn = named?.instance === undefined ? (expr.typeArgs.length > 0 ? undefined : named) : named.instance(typeArgsOf(expr).map((type) => typeIn(writer, type)), env.drops);
  const args = fn === undefined ? undefined : argumentsOf(env, expr, fn);
  if (fn === undefined || args === undefined || args.length !== fn.params.length) return undefined;

  // A drop called by name also ends the parts of what it takes, which is not written for parts with drops.
  if ([...env.drops.values()].some((drop) => drop.name === fn.name && fn.params.some((param) => typeof param !== "string" && isStructKind(param) && param.struct.fields.some((field) => needsDrop(env.drops, kindOfType(field.type)))))) return undefined;

  const held = expr.receiver === undefined ? undefined : env.locals.get(expr.receiver);
  if (held?.moved !== undefined && (movedReads.has(expr) || expr.takesReceiver === true)) writer.lines.push(`${held.moved} = true;`);

  const values: Emitted[] = [];
  const { inside, take } = holding(env);
  for (const argument of args) {
    const value = emit(argument, inside);
    if (value === undefined) return undefined;

    take(value);
    values.push(value);
  }

  const inputs: string[] = [];
  for (const [index, value] of values.entries()) {
    const wanted = fn.params[index];
    const typed = wanted === undefined ? undefined : convert(writer, value, wanted, writer.consumers.has(expr.name));
    if (typed === undefined) return undefined;

    inputs.push(typed.js);
  }

  const result = hold(writer, `${fn.name}(${inputs.join(", ")})`, fn.result);
  return result;
}
