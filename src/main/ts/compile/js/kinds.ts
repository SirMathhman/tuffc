// Which types the standalone compiler holds, and how: a number, a bigint, or a boolean for a single value, and a JavaScript
// array for an array, or for a struct, with its fields in the order they are declared.
import { isArrayKind, isRefKind, isStructKind, isText, movesOnRead, ValueKind, type ArrayKind, type Kind, type RefKind, type StructKind } from "../../core/semantics/types/kinds.ts";
import { kindOfType } from "../../core/semantics/types/type-test.ts";

/** Whether a value of the kind has a form here. Text, references, unions, fns, and a struct with methods do not yet. */
export function isHeld(kind: Kind | undefined, seen: ReadonlySet<number> = new Set()): kind is ValueKind | ArrayKind | StructKind | RefKind {
  if (kind === undefined) return false;
  if (typeof kind === "string") return true;
  if (isText(kind)) return false;
  if (isRefKind(kind)) return isHeld(kind.referent, seen);
  if (isArrayKind(kind)) return kind.slice !== true && isHeld(kind.element, seen);
  if (!isStructKind(kind)) return false;

  const { id, fields, methods, fromFn } = kind.struct;
  return methods === undefined && fromFn !== true && !seen.has(id) && fields.every((field) => isHeld(kindOfType(field.type), new Set([...seen, id])));
}

/** Whether two kinds have the same form, so a value of one is a value of the other with no change. */
export function sameForm(left: Kind, right: Kind): boolean {
  if (typeof left === "string" || typeof right === "string") return left === right;
  if (isRefKind(left)) return isRefKind(right) && left.referent !== undefined && right.referent !== undefined && sameForm(left.referent, right.referent);
  if (isArrayKind(left)) return isArrayKind(right) && sameForm(left.element, right.element);
  if (!isStructKind(left) || !isStructKind(right) || left.struct.id !== right.struct.id) return false;

  return left.struct.fields.every((field, index) => {
    const other = right.struct.fields[index];
    return other !== undefined && sameForm(kindOfType(field.type), kindOfType(other.type));
  });
}

/** Whether reading a value of the kind copies an array or struct, so the copy and its source change apart. */
export function isCopied(kind: Kind): boolean {
  return typeof kind !== "string" && !isRefKind(kind) && !movesOnRead(kind);
}
