// Writes arrays and structs: their literals, the parts read and assigned, and the for loop over an array.
import { ARGS, isArrayKind, isRefKind, isStructKind, ValueKind, type Kind } from "../../../core/semantics/types/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { movedReads } from "../../../core/semantics/types/move-reads.ts";
import { accessChain, isFresh, isTemporary } from "../../../core/syntax/access.ts";
import { ExprKind, type Accessor, type ArrayExpr, type AssignElementStatement, type Expr, type FieldExpr, type ForStatement, type IndexExpr, type StructExpr, TypeKind } from "../../../core/syntax/ast.ts";
import { isCopied, isHeld, isViewKind } from "../base/kinds.ts";
import { emitDrop, emitDue, emitLeaving, holding, needsDrop } from "../base/drops.ts";
import { convert } from "./numbers.ts";
import { narrowed } from "./unions.ts";
import { followed } from "./references.ts";
import { declare, fresh, hold, type EmitExpression, type Emitted, type EmitStatements, type Env, type Frame, type Writer } from "../base/writer.ts";

/** The value of an expression as the type wanted. */
export function typed(writer: Writer, env: Env, expr: Expr, wanted: Kind, expression: EmitExpression): Emitted | undefined {
  const value = expression(writer, env, expr);
  return value === undefined ? undefined : convert(writer, value, wanted);
}

/** The JavaScript that reads a part held in js, which is a copy when its type is copied. */
function read(writer: Writer, js: string, kind: Kind): Emitted {
  return hold(writer, isCopied(kind) ? `$.copy(${js})` : js, kind);
}

export function emitArray(writer: Writer, env: Env, expr: ArrayExpr, expression: EmitExpression): Emitted | undefined {
  const kind = writer.types.get(expr);
  if (!isHeld(kind) || typeof kind === "string" || !isArrayKind(kind)) return undefined;

  const { repeat } = expr;
  if (repeat !== undefined && needsDrop(env.drops, kind.element)) return undefined;
  if (repeat !== undefined) {
    const [element] = expr.elements;
    // [value; L] in an instance of a generic repeats as often as the length that L stands for.
    const given = repeat.param === undefined ? undefined : writer.bindings.get(repeat.param);
    const count = repeat.param === undefined ? repeat.count : given?.kind === TypeKind.Length ? given.length : undefined;
    const value = count === undefined || count === 0n || element === undefined ? undefined : typed(writer, env, element, kind.element, expression);
    return value === undefined ? undefined : hold(writer, `$.repeat(${value.js}, ${count})`, kind);
  }

  const values: string[] = [];
  const { inside, take } = holding(env);
  for (const element of expr.elements) {
    const value = typed(writer, inside, element, kind.element, expression);
    if (value === undefined) return undefined;

    take(value);
    values.push(value.js);
  }

  return hold(writer, `[${values.join(", ")}]`, kind);
}

/** The fields run in the order they are written, and are held in the order they are declared. */
export function emitStruct(writer: Writer, env: Env, expr: StructExpr, expression: EmitExpression): Emitted | undefined {
  const kind = writer.types.get(expr);
  if (!isHeld(kind) || typeof kind === "string" || !isStructKind(kind)) return undefined;

  const values = new Map<string, string>();
  const { inside, take } = holding(env);
  for (const { name, value } of expr.fields) {
    const field = kind.struct.fields.find((declared) => declared.name === name);
    const given = field === undefined ? undefined : typed(writer, inside, value, kindOfType(field.type), expression);
    if (given === undefined) return undefined;

    take(given);
    values.set(name, given.js);
  }

  return hold(writer, `[${kind.struct.fields.flatMap((field) => values.get(field.name) ?? []).join(", ")}]`, kind);
}

/** The position an index gives, as a number. */
export function position(writer: Writer, env: Env, index: Expr, expression: EmitExpression): string | undefined {
  const value = expression(writer, env, index);
  if (value?.kind === ValueKind.Number) return value.js;

  return value?.kind === ValueKind.USize ? `Number(${value.js})` : undefined;
}

/** A part of a value: the JavaScript of what holds it, the position in that, and its type. */
interface Part {
  readonly whole: string;
  readonly at: string;
  readonly kind: Kind;
}

/** The part of whole that one step selects. An index is checked as it is reached, so it fails before later steps run. */
function partOf(writer: Writer, env: Env, whole: Emitted, step: Accessor, expression: EmitExpression): Part | undefined {
  const { kind } = whole;
  if (typeof kind === "string" || isRefKind(kind)) return undefined;
  if ("index" in step) {
    if (!isArrayKind(kind)) return undefined;

    const index = position(writer, env, step.index, expression);
    if (index === undefined) return undefined;

    const view = isViewKind(kind);
    const at = hold(writer, view ? `$.at(${whole.js}, ${index})` : `$.index(${whole.js}, ${index})`, ValueKind.Number);
    return { whole: view ? `${whole.js}.o` : whole.js, at: at.js, kind: kind.element };
  }
  if (!isStructKind(kind)) return undefined;

  const at = kind.struct.fields.findIndex((declared) => declared.name === step.field);
  const field = kind.struct.fields[at];
  return field === undefined ? undefined : { whole: whole.js, at: `${at}`, kind: kindOfType(field.type) };
}

/** The value an access starts from. (*r).x reaches what r points to, which is not read as a whole. */
function rootValue(writer: Writer, env: Env, root: Expr, expression: EmitExpression): Emitted | undefined {
  if (root.kind !== ExprKind.Deref) return expression(writer, env, root);

  let value = expression(writer, env, root.operand);
  for (let level = 0; level < root.levels && value !== undefined; level += 1) {
    // A * on a value that is no reference fails when it is reached.
    if (typeof value.kind === "string" || !isRefKind(value.kind)) {
      writer.lines.push("$.misused();");
      return value;
    }

    value = followed(writer, value);
  }

  return value;
}

/** Reads the part that a chain of [index] and .field selects. A name is read where it is held, and only the part is copied. */
export function emitAccess(writer: Writer, env: Env, expr: IndexExpr | FieldExpr, expression: EmitExpression): Emitted | undefined {
  const chain = accessChain(expr);
  // this.x in an ordinary scope is the name x, which the rest of the chain starts from.
  const [first] = chain.path;
  const named = chain.root.kind === ExprKind.ThisScope && first !== undefined && !("index" in first) && env.locals.has(first.field) ? first.field : undefined;
  const root: Expr = named === undefined ? chain.root : { kind: ExprKind.Identifier, name: named, alias: false };
  const path = named === undefined ? chain.path : chain.path.slice(1);
  const local = root.kind === ExprKind.Identifier && root.local !== true ? env.locals.get(root.name) : undefined;
  let whole: Emitted | undefined = local !== undefined ? { js: local.name, kind: local.kind } : root.kind === ExprKind.Identifier && root.name !== ARGS ? undefined : rootValue(writer, env, root, expression);
  if (whole !== undefined && local !== undefined) whole = narrowed(writer, root, whole);

  // A new value that the access starts from ends here, without the part that is moved out of it.
  const temporary = isFresh(root) ? whole : undefined;
  const { inside, take } = holding(env);
  if (temporary !== undefined) take(temporary);

  for (const [index, step] of path.entries()) {
    while (whole !== undefined && typeof whole.kind !== "string" && isRefKind(whole.kind)) whole = followed(writer, whole);

    if (whole === undefined) return undefined;
    if (!("index" in step) && step.field === "length" && typeof whole.kind !== "string" && isArrayKind(whole.kind)) {
      return index === path.length - 1 ? hold(writer, `BigInt(${whole.js}.${isViewKind(whole.kind) ? "n" : "length"})`, ValueKind.USize) : undefined;
    }

    const part = partOf(writer, inside, whole, step, expression);
    if (part === undefined) return undefined;

    const js = `${part.whole}[${part.at}]`;
    whole = index === path.length - 1 ? read(writer, js, part.kind) : hold(writer, js, part.kind);
    // A part that a move takes is gone from what held it, which then no longer drops it.
    if (index === path.length - 1 && movedReads.has(expr) && !isCopied(part.kind) && needsDrop(env.drops, part.kind)) writer.lines.push(`${js} = undefined;`);
  }

  if (temporary !== undefined) emitDrop(writer, env.drops, temporary.js, temporary.kind);

  // A chain that is only this.x reads the name.
  return path.length === 0 && whole !== undefined ? read(writer, whole.js, whole.kind) : whole;
}

/** The value to store over old, whose arrays must have the lengths old has, all the way down. */
export function stored(old: string, value: Emitted): string {
  return typeof value.kind !== "string" && isArrayKind(value.kind) ? `$.sameLengths(${old}, ${value.js})` : value.js;
}

/** NAME[index].field... = value. The path is followed and checked before the value runs. */
export function emitAssignElement(writer: Writer, env: Env, stmt: AssignElementStatement, expression: EmitExpression): Env | undefined {
  const local = env.locals.get(stmt.name);
  if (local === undefined) return undefined;

  let part: Part | undefined;
  let whole: Emitted | undefined = { js: local.name, kind: local.kind };
  // The name's mut says whether its parts may be written, until a reference is passed through, which then says it.
  let writable = local.mutable;
  for (const step of stmt.path) {
    if (part !== undefined) whole = hold(writer, `${part.whole}[${part.at}]`, part.kind);

    while (whole !== undefined && typeof whole.kind !== "string" && isRefKind(whole.kind)) {
      writable = whole.kind.writable;
      whole = followed(writer, whole);
    }

    part = whole === undefined ? undefined : partOf(writer, env, whole, step, expression);
    if (part === undefined) return undefined;
  }

  if (part === undefined) return undefined;
  // The check leaves a write to a part of a name without mut to the run, which fails here before the value runs.
  if (!writable) {
    writer.lines.push("$.immutable();");
    return env;
  }

  const value = typed(writer, env, stmt.value, part.kind, expression);
  if (value === undefined) return undefined;

  const slot = `${part.whole}[${part.at}]`;
  const given = hold(writer, stored(slot, value), value.kind);
  if (needsDrop(env.drops, part.kind)) {
    writer.lines.push(`if (${slot} !== undefined) {`);
    emitDrop(writer, env.drops, slot, part.kind);
    writer.lines.push("}");
  }

  writer.lines.push(`${slot} = ${given.js};`);
  return env;
}

/** The elements are taken once, and each run spends a step and binds a copy of the next one. */
export function emitFor(writer: Writer, env: Env, stmt: ForStatement, expression: EmitExpression, statements: EmitStatements): Env | undefined {
  let array = expression(writer, env, stmt.iterable);
  // A loop over a reference goes through the array it points to.
  while (array !== undefined && typeof array.kind !== "string" && isRefKind(array.kind)) array = followed(writer, array);

  if (array === undefined || typeof array.kind === "string" || !isArrayKind(array.kind)) return undefined;

  // A temporary array ends with its loop, also when a return or a yield leaves it.
  const ending: Frame = [];
  if (isTemporary(stmt.iterable) && needsDrop(env.drops, array.kind)) ending.push({ local: { name: array.js, kind: array.kind, mutable: false }, drops: env.drops, last: 0 });

  const index = fresh(writer, "n");
  const { element } = array.kind;
  const view = isViewKind(array.kind);
  writer.lines.push(`for (let ${index} = 0; ${index} < ${array.js}.${view ? "n" : "length"}; ${index} += 1) {`, "$.step();");
  const next = view ? `${array.js}.o[${array.js}.s + ${index}]` : `${array.js}[${index}]`;
  const local = declare(writer, stmt.name, isCopied(element) ? `$.copy(${next})` : next, element, false);
  const inner = statements(writer, { ...env, frames: [...env.frames, ending], locals: new Map(env.locals).set(stmt.name, local) }, stmt.body);
  if (inner === undefined) return undefined;

  emitLeaving(writer, inner, env.frames.length + 1);
  writer.lines.push("}");
  emitDue(writer, ending);
  return env;
}
