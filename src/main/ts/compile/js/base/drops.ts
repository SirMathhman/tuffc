// Writes the drops of values: a value's own drop, and then its parts, last first, as dropCell of the interpreter does. A name
// that owns a value has a flag, set when the value moves, and the blocks around each point hold the drops still due there.
import { isArrayKind, isRefKind, isStructKind, isUnionKind, ownedChainOf, sameKind, ValueKind, type Kind } from "../../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { ExprKind, TypeKind } from "../../../core/syntax/base/ast.ts";
import { tagOf } from "./tags.ts";
import { DROP_KEY, fresh, type Drop, type Drops, type Emitted, type Env, type Frame, type Local, type Writer } from "./writer.ts";

/** The key of the drop of a struct. The drop of an owned type is under the type's own name. */
export function structKey(name: string): string {
  return `struct ${name}`;
}

/** The key that says a struct's values may carry the drop of an owned type that they have forgotten. */
export function carriedKey(struct: string): string {
  return `carried ${struct}`;
}

function mayCarry(drops: Drops, kind: Kind): boolean {
  return typeof kind !== "string" && !isRefKind(kind) && isStructKind(kind) && ownedChainOf(kind) === undefined && drops.has(carriedKey(kind.struct.name));
}

/** The fn that drops a value of the kind itself, or undefined when it has none. */
function ownDrop(drops: Drops, kind: Kind): string | undefined {
  if (typeof kind === "string" || isRefKind(kind)) return undefined;

  const owned = ownedChainOf(kind)?.[0];
  if (owned !== undefined) {
    const drop = drops.get(owned);
    return drop?.resolve === undefined ? drop?.name : drop.resolve(kind);
  }
  if (!isStructKind(kind)) return undefined;

  const drop = drops.get(structKey(kind.struct.name));
  return drop !== undefined && sameKind(drop.kind, kind) ? drop.name : undefined;
}

/** The kinds of the parts of a struct or array kind, which are dropped with it. */
function partKinds(kind: Kind): readonly Kind[] {
  if (typeof kind === "string") return [];
  if (isUnionKind(kind)) return kind.members;
  if (isArrayKind(kind)) return [kind.element];

  return isStructKind(kind) ? kind.struct.fields.map((field) => kindOfType(field.type)) : [];
}

/** Whether ending a value of the kind runs any drop. */
export function needsDrop(drops: Drops, kind: Kind): boolean {
  return drops.size > 0 && (ownDrop(drops, kind) !== undefined || mayCarry(drops, kind) || partKinds(kind).some((part) => needsDrop(drops, part)));
}

/** Writes the drop of the value that js reads. A part that a move has taken is undefined, and is skipped. */
export function emitDrop(writer: Writer, drops: Drops, js: string, kind: Kind, shallow = false): void {
  if (typeof kind === "string" || !needsDrop(drops, kind)) return;
  if (shallow || !mayCarry(drops, kind)) return emitOwnAndParts(writer, drops, js, kind, shallow);

  writer.lines.push(`if (${js}[${DROP_KEY}] !== undefined) {`, `${js}[${DROP_KEY}]($.copy(${js}));`, "} else {");
  emitOwnAndParts(writer, drops, js, kind, shallow);
  writer.lines.push("}");
}

function emitOwnAndParts(writer: Writer, drops: Drops, js: string, kind: Exclude<Kind, string>, shallow: boolean): void {

  const own = shallow ? undefined : ownDrop(drops, kind);
  // The drop takes a copy, so a part that it moves out of its receiver is still dropped here.
  if (own !== undefined) writer.lines.push(`${own}($.copy(${js}));`);
  // The drop of an owned type ends the value: the fn it names takes it as the base type and drops what it holds.
  if (own !== undefined && ownedChainOf(kind) !== undefined) return;

  if (isUnionKind(kind)) {
    for (const member of kind.members) {
      if (!needsDrop(drops, member)) continue;

      writer.lines.push(`if (${js}.t === ${tagOf(writer, member)}) {`);
      emitDrop(writer, drops, `${js}.v`, member);
      writer.lines.push("}");
    }

    return;
  }

  if (isArrayKind(kind)) {
    const index = fresh(writer, "n");
    writer.lines.push(`for (let ${index} = ${js}.length - 1; ${index} >= 0; ${index} -= 1) if (${js}[${index}] !== undefined) {`);
    emitDrop(writer, drops, `${js}[${index}]`, kind.element);
    writer.lines.push("}");
    return;
  }

  // The fields of a struct end last first.
  for (const field of isStructKind(kind) ? [...kind.struct.fields].reverse() : []) {
    const part = kindOfType(field.type);
    if (!needsDrop(drops, part)) continue;

    const read = `${js}[${JSON.stringify(field.name)}]`;
    writer.lines.push(`if (${read} !== undefined) {`);
    emitDrop(writer, drops, read, part);
    writer.lines.push("}");
  }
}

/** Gives a name that owns a value with a drop its flag, and adds the drop to the frame. last is the statement it follows. */
export function own(writer: Writer, drops: Drops, frame: Frame, local: Local, last: number, shallow = false): Local {
  if (!needsDrop(drops, local.kind)) return local;

  const moved = fresh(writer, "m");
  writer.lines.push(`let ${moved} = false;`);
  const owner = { ...local, moved };
  frame.push({ local: owner, drops, last, shallow });
  return owner;
}

/**
 * The entries that say which structs may carry the drop of an owned type, for every such drop the program declares. A fn
 * declared ahead of one can still be given a value that has forgotten its owned type.
 */
export function carriedDrops(node: unknown, found = new Map<string, Drop>(), seen = new Set<object>()): Drops {
  if (typeof node !== "object" || node === null || seen.has(node)) return found;

  seen.add(node);
  if ("drops" in node && node.drops !== undefined && "params" in node && Array.isArray(node.params)) {
    const name = structNameOf(node.params.find(() => true));
    if (name !== undefined) found.set(carriedKey(name), { name: "", kind: ValueKind.Void });
  }
  for (const child of Object.values(node)) carriedDrops(child, found, seen);

  return found;
}

/** The name of the struct that a parameter is declared to be. */
function structNameOf(param: unknown): string | undefined {
  if (typeof param !== "object" || param === null || !("type" in param)) return undefined;

  const { type } = param;
  return typeof type === "object" && type !== null && "kind" in type && type.kind === TypeKind.Struct && "name" in type && typeof type.name === "string" ? type.name : undefined;
}

/** Whether the program declares a drop anywhere, which a method value written ahead of it cannot yet see. */
export function declaresDrop(node: unknown, seen = new Set<object>()): boolean {
  if (typeof node !== "object" || node === null || seen.has(node)) return false;

  seen.add(node);
  // A fn that names what it drops, or any fn called drop, which is all a struct's drop can be called.
  if (("drops" in node && node.drops !== undefined) || ("name" in node && node.name === "drop" && "params" in node)) return true;

  return Object.values(node).some((child) => declaresDrop(child, seen));
}

/** The names of the fns that a drop of an owned type passes its value to. */
export function consumerNames(node: unknown, names = new Set<string>(), seen = new Set<object>()): ReadonlySet<string> {
  if (typeof node !== "object" || node === null || seen.has(node)) return names;

  seen.add(node);
  if ("drops" in node && node.drops !== undefined && "body" in node) calledNames(node.body, names, new Set());
  for (const child of Object.values(node)) consumerNames(child, names, seen);

  return names;
}

function calledNames(node: unknown, names: Set<string>, seen: Set<object>): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if ("kind" in node && node.kind === ExprKind.Call && "name" in node && typeof node.name === "string") names.add(node.name);
  for (const child of Object.values(node)) calledNames(child, names, seen);
}

/** Writes the drops of a frame that are due at last, or every one left, last declared first. */
export function emitDue(writer: Writer, frame: Frame, last?: number): void {
  for (let index = frame.length - 1; index >= 0; index -= 1) {
    const due = frame[index];
    if (due === undefined || (last !== undefined && due.last !== last)) continue;

    if (last !== undefined) frame.splice(index, 1);

    writer.lines.push(due.local.moved === undefined ? "{" : `if (!${due.local.moved}) {`);
    emitDrop(writer, due.drops, due.local.name, due.local.kind, due.shallow);
    writer.lines.push("}");
  }
}

/** Writes the drops of the frames from depth inward, which a yield or a return leaves. */
export function emitLeaving(writer: Writer, env: Env, depth: number): void {
  for (const frame of env.frames.slice(depth).reverse()) emitDue(writer, frame);
}

/** The values taken for an expression that is being built, which a return out of one of its parts would leave behind. */
export interface Holding {
  /** The env to write the parts in, so a return among them drops what was taken before it. */
  readonly inside: Env;
  take(value: Emitted): void;
}

export function holding(env: Env): Holding {
  const taken: Frame = [];
  return {
    inside: { ...env, frames: [...env.frames, taken] },
    take(value) {
      if (needsDrop(env.drops, value.kind)) taken.push({ local: { name: value.js, kind: value.kind, mutable: false }, drops: env.drops, last: 0 });
    },
  };
}
