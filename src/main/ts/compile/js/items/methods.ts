// Writes the methods of structs and bare this. A method sees only its struct's fields, its parameters, and the methods declared
// before it, so each is one function (self, ...args) written ahead of the program, at the first call that needs it.
import { collectCalled } from "../../../core/semantics/functions/recursion.ts";
import { isArrayKind, isRefKind, isStructKind, ValueKind, ARGS, type Kind, type StructKind } from "../../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { ExprKind, TypeKind, type CallExpr, type Expr, type FnParam, type MethodDecl, type ThisScopeExpr } from "../../../core/syntax/base/ast.ts";
import { movedReads } from "../../../core/semantics/types/move-reads.ts";
import { emitDue, holding, needsDrop, own } from "../base/drops.ts";
import { annotated, isCopied, isHeld, resultKind } from "../base/kinds.ts";
import { typeIn } from "../base/bound.ts";
import { keyOf } from "../base/tags.ts";
import { bindTypes } from "../../../core/syntax/types/instantiate.ts";
import { referenceJs, CHECKED_WRITE, declare, fresh, hold, type Drops, type EmitExpression, type Emitted, type Env, type Fn, type Frame, type Local, type Writer } from "../base/writer.ts";
import { typed } from "../data/aggregates.ts";
import { convert } from "../data/numbers.ts";
import { followed } from "../data/references.ts";

/** A struct value with the type wanted, when it has the same fields by name: the type a struct-fn gives what it builds. */
export function labelled(value: Emitted, wanted: Kind): Emitted {
  const { kind } = value;
  if (typeof kind === "string" || typeof wanted === "string" || !isStructKind(kind) || !isStructKind(wanted)) return value;

  const same = kind.struct.fields.length === wanted.struct.fields.length && kind.struct.fields.every((field, index) => wanted.struct.fields[index]?.name === field.name);
  return same ? { js: value.js, kind: wanted } : value;
}

/** A bare this: the values of the names its struct holds, by the names of its fields. It moves the values that names own. */
export function emitThis(writer: Writer, env: Env, expr: ThisScopeExpr): Emitted | undefined {
  const kind = writer.types.get(expr);
  if (kind === undefined || typeof kind === "string" || !isStructKind(kind)) return undefined;

  const values: string[] = [];
  for (const field of kind.struct.fields) {
    const local = env.locals.get(field.name);
    const wanted = kindOfType(field.type);
    const held = local !== undefined ? { js: isCopied(local.kind) ? `$.copy(${local.name})` : local.name, kind: local.kind } : field.name === ARGS ? { js: "$.args", kind: wanted } : undefined;
    // A plain number is held as an I32, since each field has a type.
    const value = held === undefined ? undefined : convert(writer, held, wanted);
    if (value === undefined) return undefined;

    values.push(`[${JSON.stringify(field.name)}]: ${value.js}`);
    if (local?.moved !== undefined) writer.lines.push(`${local.moved} = true;`);
  }

  return isHeld(kind) ? hold(writer, `{ ${values.join(", ")} }`, kind) : undefined;
}

/** The argument, with its comma, for the receiver a method declares: the reference to the struct, or a copy of the struct. */
export function receiverText(receiver: FnParam | undefined, struct: string, reference: string): string {
  if (receiver === undefined) return "";

  return receiver.type.kind === TypeKind.Ref ? `${reference}, ` : `$.copy(${struct}), `;
}

/** The fields of self as the names a method sees, which it may assign where it mutates and the field is mut. */
function fieldLocals(struct: StructKind, method: MethodDecl): Map<string, Local> {
  return new Map(struct.struct.fields.map((field): [string, Local] => [field.name, { name: `self[${JSON.stringify(field.name)}]`, box: "self", key: JSON.stringify(field.name), kind: kindOfType(field.type), mutable: method.mutates === true && field.mutable }]));
}

/** The modules that a method's body names, as the names it sees, each read from self. Undefined when one is not written yet. */
function moduleLocals(writer: Writer, struct: StructKind, method: MethodDecl): Map<string, Local> | undefined {
  const locals = new Map<string, Local>();
  for (const touch of method.modules ?? []) {
    if (!touch.direct) continue;

    const kind = writer.moduleKinds.get(struct.struct.id)?.get(touch.name);
    if (kind === undefined) return undefined;

    const key = JSON.stringify(`&${touch.name}`);
    locals.set(touch.name, { name: `self[${key}]`, box: "self", key, kind, mutable: true });
  }

  return locals;
}

/** Writes a method with the type parameters of its struct standing for the arguments of this instance of it. */
export function methodFn(writer: Writer, drops: Drops, struct: StructKind, method: MethodDecl, expression: EmitExpression, takes = false): Fn | undefined {
  const { template, args } = struct.struct;
  const held = writer.bindings;
  if (template !== undefined) writer.bindings = new Map([...held, ...bindTypes(template.params, args)]);

  const fn = writeMethod(writer, drops, struct, method, expression, takes);
  writer.bindings = held;
  return fn;
}

/** The function of a method, which is written the first time it is asked for. The siblings it may call are written before it. */
function writeMethod(writer: Writer, drops: Drops, struct: StructKind, method: MethodDecl, expression: EmitExpression, takes: boolean): Fn | undefined {
  const owner = keyOf(writer, struct);
  if (owner === undefined) return undefined;

  const key = `${owner}.${method.name}${takes ? " taken" : ""}`;
  const written = writer.methods.get(key);
  if (written !== undefined) return written;
  if (method.thisResult === true && method.returnType.kind !== TypeKind.Struct) return undefined;

  const result = method.returnType.kind === TypeKind.Void ? ValueKind.Void : resultKind(writer, method);
  const params = [...(method.receiver === undefined ? [] : [method.receiver]), ...method.params];
  const kinds = params.map((param) => annotated(typeIn(writer, param.type)));
  if (result === undefined || kinds.includes(undefined)) return undefined;

  const names = params.map(() => fresh(writer, "a"));
  const fn: Fn = { name: fresh(writer, "f"), params: method.params.flatMap((param) => annotated(typeIn(writer, param.type)) ?? []), result };
  // Kept before the body is written, so that a method that calls itself, or one that calls back, finds it.
  writer.methods.set(key, fn);

  // The methods declared before this one are written, and those from this one on that its body calls.
  const methods = struct.struct.methods ?? [];
  const called = new Set<string>();
  collectCalled(method.body, called);
  const self = methods.indexOf(method);
  const reached: (readonly [string, Fn])[] = [];
  for (const [index, sibling] of methods.entries()) {
    if (index >= self && !called.has(sibling.name)) continue;

    const written = methodFn(writer, drops, struct, sibling, expression);
    if (written === undefined) return undefined;

    reached.push([sibling.name, written]);
  }

  const start = writer.lines.length;
  writer.lines.push(`const ${fn.name} = (${["self", ...names].join(", ")}) => {`);
  const locals = moduleLocals(writer, struct, method);
  if (locals === undefined) return undefined;

  for (const [name, local] of fieldLocals(struct, method)) locals.set(name, local);

  const siblings = new Map<string, Fn>();
  for (const [name, sibling] of reached) {
    const bound = fresh(writer, "f");
    // A sibling that names a receiver is given this struct as it, which its caller does not write.
    const receiver = methods.find((candidate) => candidate.name === name)?.receiver;
    const given = receiverText(receiver, "self", referenceJs("[self]", 0));
    writer.lines.push(`const ${bound} = (...args) => ${sibling.name}(self, ${given}...args);`);
    siblings.set(name, { ...sibling, name: bound });
  }

  const frame: Frame = [];
  for (const [index, param] of params.entries()) {
    const kind = kinds[index];
    const name = names[index];
    if (kind === undefined || name === undefined) return undefined;

    const local = declare(writer, param.name, name, kind, false);
    // The receiver is the method's to drop only when the call takes it from its name.
    locals.set(param.name, param === method.receiver && !takes ? local : own(writer, drops, frame, local, 0));
  }

  const inside: Env = { locals, fns: siblings, returns: result, drops, frames: [frame], fnDepth: 0 };
  const body = expression(writer, inside, method.body);
  const value = body === undefined ? undefined : convert(writer, labelled(body, result), result);
  if (value === undefined) return undefined;

  emitDue(writer, frame);
  writer.lines.push("return " + value.js + ";", "};");
  writer.prelude.push(...writer.lines.splice(start));
  return fn;
}

/** A struct that a call reaches, and whether it may be changed that way. */
interface Reached {
  readonly value: Emitted;
  readonly writable: boolean;
}

/** The struct that a name holds, through any references, and whether it may be changed the way it is reached. */
function receiverStruct(writer: Writer, local: Local): Reached | undefined {
  let value: Emitted = { js: local.name, kind: local.kind };
  let writable = local.mutable;
  while (typeof value.kind !== "string" && isRefKind(value.kind)) {
    writable = value.kind.writable;
    const inner = followed(writer, value);
    if (inner === undefined) return undefined;

    value = inner;
  }

  return { value, writable };
}

/** Whether NAME.f(...) calls a method of the struct that NAME holds, seen through any references. */
export function isMethodCall(env: Env, expr: CallExpr): boolean {
  let kind = expr.receiver === undefined ? undefined : env.locals.get(expr.receiver)?.kind;
  while (kind !== undefined && typeof kind !== "string" && isRefKind(kind)) kind = kind.referent;

  return kind !== undefined && typeof kind !== "string" && !isArrayKind(kind) && isStructKind(kind) && kind.struct.methods?.some((method) => method.name === expr.name) === true;
}

/** NAME.f(...) as a method: the check that the struct may be changed, then the arguments in order. */
export function emitMethodCall(writer: Writer, env: Env, expr: CallExpr, expression: EmitExpression): Emitted | undefined {
  const local = expr.receiver === undefined ? undefined : env.locals.get(expr.receiver);
  if (local === undefined || expr.receiver === undefined) return undefined;

  const reached = receiverStruct(writer, local);
  const kind = reached?.value.kind;
  if (reached === undefined || kind === undefined || typeof kind === "string" || !isStructKind(kind)) return undefined;

  const method = kind.struct.methods?.find((candidate) => candidate.name === expr.name);
  const takes = method?.receiver !== undefined && method.receiver.type.kind !== TypeKind.Ref && (movedReads.has(expr) || expr.takesReceiver === true) && needsDrop(env.drops, kind);
  const fn = method === undefined ? undefined : methodFn(writer, env.drops, kind, method, expression, takes);
  if (method === undefined || fn === undefined || expr.args.length !== fn.params.length) return undefined;
  if (method.mutates === true && !reached.writable) {
    writer.refusal = CHECKED_WRITE;
    return undefined;
  }

  const receiver = methodReceiver(writer, env, expr, method, reached.value, expression);
  const inputs = argumentsOf(writer, env, expr.args, fn.params, expression);
  if (receiver === undefined || inputs === undefined) return undefined;

  // The name is the method's to drop from here on.
  if (takes && local.moved !== undefined) writer.lines.push(`${local.moved} = true;`);

  return hold(writer, `${fn.name}(${[reached.value.js, ...receiver, ...inputs].join(", ")})`, fn.result);
}

/** The argument for the receiver that a method names, which is none for one that names none. */
function methodReceiver(writer: Writer, env: Env, expr: CallExpr, method: MethodDecl, struct: Emitted, expression: EmitExpression): readonly string[] | undefined {
  const { receiver } = method;
  const name = expr.receiver;
  if (receiver === undefined) return [];
  if (name === undefined) return undefined;

  const taken = receiver.type.kind !== TypeKind.Ref;

  const held = env.locals.get(name)?.kind;
  // Through a reference the receiver is that reference, or the struct it holds when the method takes the struct itself.
  if (held !== undefined && typeof held !== "string" && isRefKind(held)) {
    const local = env.locals.get(name);
    return local === undefined ? undefined : [taken ? `$.copy(${struct.js})` : local.name];
  }

  const self: Expr = receiver.type.kind === TypeKind.Ref ? { kind: ExprKind.Ref, name, indexes: [], writable: receiver.type.writable } : { kind: ExprKind.Identifier, name, alias: false };
  const value = expression(writer, env, self);
  return value === undefined ? undefined : [value.js];
}

function argumentsOf(writer: Writer, env: Env, args: readonly Expr[], params: readonly Kind[], expression: EmitExpression): readonly string[] | undefined {
  const inputs: string[] = [];
  const { inside, take } = holding(env);
  for (const [index, argument] of args.entries()) {
    const wanted = params[index];
    const value = wanted === undefined ? undefined : typed(writer, inside, argument, wanted, expression);
    if (value === undefined) return undefined;

    take(value);
    inputs.push(value.js);
  }

  return inputs;
}
