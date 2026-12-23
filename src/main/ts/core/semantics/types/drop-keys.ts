// The names under which drops are stored, which every pass shares so that none of them decides again what a fn drops.
import { TypeKind, type FnParam } from "../../syntax/base/ast.ts";
import { isArrayKind, isScalarKind, isStructKind, ownedChainOf, type Kind } from "./base/kinds.ts";

/** The parts of a fn that say whether it is a drop. */
export interface DropShape {
  readonly name: string;
  readonly params: readonly FnParam[];
  /** The owned type that the fn drops, as type NAME = BASE drop f; declares it. */
  readonly drops?: string;
}

/** The name under which the drop of a struct or an owned type is stored. The space keeps it out of the names a program can write. */
export function structDropKey(struct: string): string {
  return `drop ${struct}`;
}

/**
 * What a fn drops: the owned type that declares it, or the struct that a fn named drop takes by value as its receiver (W.this).
 * Undefined for any other fn.
 */
export function droppedBy(fn: DropShape): string | undefined {
  if (fn.drops !== undefined) return fn.drops;

  const receiver = fn.params[0];
  if (fn.name !== "drop" || receiver === undefined || !receiver.name.endsWith(".this")) return undefined;

  return receiver.type.kind === TypeKind.Struct && receiver.type.owned === undefined ? receiver.type.name : undefined;
}

/** The names of the drops a value of this kind takes, most specific first: each owned type it is, then its struct. */
export function dropNames(kind: Kind): readonly string[] {
  return [...(ownedChainOf(kind) ?? []), ...(isScalarKind(kind) || !isStructKind(kind) ? [] : [kind.struct.name])];
}

/** The family that all array owned types share. */
export const ARRAY_FAMILY = "drops array";

/** The family of the drops of one struct and its owned types. */
export function structFamily(id: string): string {
  return `drops ${id}`;
}

/**
 * The name under which the borrow check holds what every drop of one struct and its owned types does, since a value of the struct
 * may have been given any of them. Array owned types share one family. Undefined for a kind that is never dropped.
 */
export function dropFamilyKey(kind: Kind): string | undefined {
  if (isScalarKind(kind)) return undefined;
  if (isStructKind(kind)) return structFamily(String(kind.struct.id));

  return isArrayKind(kind) ? ARRAY_FAMILY : undefined;
}

/** The family of the drop that a fn declares. Undefined for a fn that is no drop. */
export function familyOfDrop(fn: DropShape): string | undefined {
  const type = fn.params[0]?.type;
  if (droppedBy(fn) === undefined || type === undefined) return undefined;

  return type.kind === TypeKind.Struct ? structFamily(String(type.id)) : ARRAY_FAMILY;
}
