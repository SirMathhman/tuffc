// Writes references. A reference is an object that names a place: a container o and a key k in it, so o[k] reads and writes
// the place. A name that is borrowed anywhere is held in a box of one element, which its references share.
import { isArrayKind, isRefKind, sliceKind, type Kind, type RefKind } from "../../../core/semantics/types/base/kinds.ts";
import { isProvenIndex } from "../../../core/semantics/structs/index-proof.ts";
import { operatorExpansion } from "../../../core/semantics/state/struct-equality.ts";
import { isReceiverName, PATH_SEPARATOR } from "../../../core/syntax/nodes/ast-kinds.ts";
import { ExprKind, type AssignDerefStatement, type DerefExpr, type Expr, type RefExpr } from "../../../core/syntax/base/ast.ts";
import { isCopied, isHeld, isViewKind } from "../base/kinds.ts";
import { CHECKED_DEREF, CHECKED_WRITE, hold, type EmitExpression, type Emitted, type Env, type Writer } from "../base/writer.ts";

/** Adds a borrowed name. A member of a namespace is named by its path here, and by its own name where it is declared. */
function boxed(name: string, names: Set<string>): void {
  names.add(name);
  const at = name.lastIndexOf(PATH_SEPARATOR);
  if (at >= 0) names.add(name.slice(at + PATH_SEPARATOR.length));
}

function borrows(pattern: unknown): boolean {
  return typeof pattern === "object" && pattern !== null && "borrowed" in pattern && pattern.borrowed === true;
}

function takesModule(pattern: unknown): boolean {
  return typeof pattern === "object" && pattern !== null && "module" in pattern && pattern.module === true;
}

function addName(subject: unknown, names: Set<string>): void {
  if (typeof subject === "object" && subject !== null && "kind" in subject && subject.kind === ExprKind.Identifier && "name" in subject && typeof subject.name === "string") boxed(subject.name, names);
}

/** The names borrowed anywhere under node, whose lets and parameters are boxed. */
export function borrowedNames(node: unknown, names = new Set<string>(), seen = new Set<object>()): ReadonlySet<string> {
  if (typeof node !== "object" || node === null || seen.has(node)) return names;

  seen.add(node);
  const expansion = operatorExpansion(node);
  if (expansion !== undefined) borrowedNames(expansion, names, seen);
  if ("kind" in node && node.kind === ExprKind.Ref && "name" in node && typeof node.name === "string") boxed(node.name, names);
  // A call on a receiver may pass &NAME, which the tree does not write.
  if ("kind" in node && node.kind === ExprKind.Call && "receiver" in node && typeof node.receiver === "string") boxed(node.receiver, names);

  // A borrowing pattern takes references into what a name holds, which its let or its match names.
  if ("pattern" in node && (borrows(node.pattern) || takesModule(node.pattern)) && "value" in node) addName(node.value, names);
  if ("scrutinee" in node && "arms" in node && Array.isArray(node.arms) && node.arms.some((arm: unknown) => typeof arm === "object" && arm !== null && "shape" in arm && borrows(arm.shape))) addName(node.scrutinee, names);

  for (const child of Object.values(node)) borrowedNames(child, names, seen);

  return names;
}

/** The value a reference of this kind points to, read where it is. */
export function followed(writer: Writer, value: Emitted): Emitted | undefined {
  const { kind } = value;
  if (typeof kind === "string" || !isRefKind(kind) || kind.referent === undefined) return undefined;
  // A reference to a slice is itself the view of the slice.
  if (isViewKind(kind.referent)) return { js: value.js, kind: kind.referent };
  if (!isHeld(kind.referent)) return undefined;

  return hold(writer, `${value.js}.o[${value.js}.k]`, kind.referent);
}

/** &[mut] NAME[index]...: the box of the name, or the array and position the indexes reach. */
export function emitRef(writer: Writer, env: Env, expr: RefExpr, expression: EmitExpression, position: (index: Expr) => string | undefined): Emitted | undefined {
  const local = env.locals.get(expr.name);
  if (local?.box === undefined) return undefined;

  // &T.this of a receiver that already is a reference is that same reference.
  if (isReceiverName(expr.name) && expr.indexes.length === 0 && typeof local.kind !== "string" && isRefKind(local.kind)) return hold(writer, local.name, local.kind);

  let place = { container: local.box, key: local.key ?? "0", kind: local.kind };
  // The name's mut says whether the place may be written, until a reference is passed through, which then says it.
  let writable = local.mutable;
  for (const index of expr.indexes) {
    let whole = hold(writer, `${place.container}[${place.key}]`, place.kind);
    // An index reaches through references to the array they point to.
    while (typeof whole.kind !== "string" && isRefKind(whole.kind)) {
      writable = whole.kind.writable;
      const inner = followed(writer, whole);
      if (inner === undefined) return undefined;

      whole = inner;
    }

    const at = typeof whole.kind !== "string" && isArrayKind(whole.kind) ? position(index) : undefined;
    if (at === undefined || typeof whole.kind === "string" || !isArrayKind(whole.kind)) return undefined;

    const view = isViewKind(whole.kind);
    const proven = isProvenIndex(index);
    if (!view && !proven) return undefined;

    const key = hold(writer, view ? (proven ? `${whole.js}.s + ${at}` : `$.at(${whole.js}, ${at})`) : at, whole.kind.element).js;
    place = { container: view ? `${whole.js}.o` : whole.js, key, kind: whole.kind.element };
  }

  if (expr.range === undefined) {
    if (expr.writable && !writable) {
      writer.refusal = CHECKED_WRITE;
      return undefined;
    }

    const kind: RefKind = { referent: place.kind, writable: expr.writable };
    return hold(writer, `{ o: ${place.container}, k: ${place.key} }`, kind);
  }

  let whole = hold(writer, `${place.container}[${place.key}]`, place.kind);
  while (typeof whole.kind !== "string" && isRefKind(whole.kind)) {
    writable = whole.kind.writable;
    const inner = followed(writer, whole);
    if (inner === undefined) return undefined;

    whole = inner;
  }
  if (typeof whole.kind === "string" || !isArrayKind(whole.kind)) return undefined;

  const ends: string[] = [];
  for (const end of [expr.range.start, expr.range.end]) {
    const at = end === undefined ? "undefined" : position(end);
    if (at === undefined) return undefined;

    ends.push(at);
  }

  const slice: RefKind = { referent: sliceKind(whole.kind), writable: expr.writable };
  const view = hold(writer, `$.slice(${isViewKind(whole.kind) ? whole.js : `$.view(${whole.js})`}, ${ends.join(", ")})`, slice);
  if (expr.writable && !writable) {
    writer.refusal = CHECKED_WRITE;
    return undefined;
  }

  return view;
}

export function emitDeref(writer: Writer, env: Env, expr: DerefExpr, expression: EmitExpression): Emitted | undefined {
  let value = expression(writer, env, expr.operand);
  for (let level = 0; level < expr.levels && value !== undefined; level += 1) {
    // A * on a value that is no reference is refused before the run.
    if (typeof value.kind === "string" || !isRefKind(value.kind)) {
      writer.refusal = CHECKED_DEREF;
      return undefined;
    }

    value = followed(writer, value);
  }

  // The chain reaches a copy: a number, boolean, reference, or copy array or struct, which is copied as it is read.
  if (value === undefined || typeof value.kind === "string") return value;
  if (isRefKind(value.kind)) {
    // A &mut would move out of its reference, which the check before the run refuses.
    if (value.kind.writable) {
      writer.refusal = CHECKED_DEREF;
      return undefined;
    }

    return value;
  }
  if (!isCopied(value.kind)) {
    writer.refusal = CHECKED_DEREF;
    return undefined;
  }

  return hold(writer, `$.copy(${value.js})`, value.kind);
}

/** *TARGET = value: the last reference passed through must be &mut, which the check has seen. */
export function emitAssignDeref(writer: Writer, env: Env, stmt: AssignDerefStatement, expression: EmitExpression, store: (old: string, value: Emitted, wanted: Kind) => string | undefined): Env | undefined {
  let reference = expression(writer, env, stmt.target);
  for (let level = 1; level < stmt.levels && reference !== undefined; level += 1) reference = followed(writer, reference);

  const kind = reference?.kind;
  if (reference === undefined || kind === undefined || typeof kind === "string" || !isRefKind(kind) || !isHeld(kind.referent)) return undefined;

  if (!kind.writable) {
    writer.refusal = CHECKED_WRITE;
    return undefined;
  }
  if (typeof kind.referent !== "string" && !isRefKind(kind.referent) && !isCopied(kind.referent)) {
    writer.refusal = CHECKED_DEREF;
    return undefined;
  }

  const value = expression(writer, env, stmt.value);
  // A number cannot be written over a reference that the chain ends at.
  if (value !== undefined && typeof value.kind === "string" && typeof kind.referent !== "string" && isRefKind(kind.referent)) {
    writer.refusal = CHECKED_DEREF;
    return undefined;
  }

  const place = `${reference.js}.o[${reference.js}.k]`;
  const given = value === undefined ? undefined : store(place, value, kind.referent);
  if (given === undefined) return undefined;

  writer.lines.push(`${place} = ${given};`);
  return env;
}
