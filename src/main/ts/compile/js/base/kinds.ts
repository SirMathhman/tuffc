// Which types the standalone compiler holds, and how: a number, a bigint, or a boolean for a single value, and a JavaScript
// array for an array, and an object of the fields by name for a struct. A host function is given and gives these as they are.
import { isArrayKind, isFnKind, isParamKind, isRefKind, isStructKind, isUnionKind, movesOnRead, ValueKind, type ArrayKind, type FnKind, type Kind, type RefKind, type StructKind, type UnionKind } from "../../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { TypeKind, type Expr, type InferredType, type TypeExpr } from "../../../core/syntax/base/ast.ts";
import { typeName } from "../../../core/syntax/types/type-name.ts";
import { typeIn } from "./bound.ts";
import type { Writer } from "./writer.ts";

/** Whether a kind is a slice, whose value is a view { o, s, n }: the n elements of the array o from s. */
export function isViewKind(kind: Kind | undefined): kind is ArrayKind {
  return kind !== undefined && typeof kind !== "string" && isArrayKind(kind) && kind.slice === true;
}

/** Whether a kind is what a contract object refers to, which is only ever behind a reference. */
function isObject(kind: Kind | undefined): boolean {
  return kind !== undefined && typeof kind !== "string" && isParamKind(kind) && kind.object === true;
}

/** Whether a value of the kind has a form here. A struct with methods do not yet. */
export function isHeld(kind: Kind | undefined, seen: ReadonlySet<string> = new Set()): kind is ValueKind | ArrayKind | StructKind | RefKind | FnKind | UnionKind {
  if (kind === undefined) return false;
  if (typeof kind === "string") return true;
  if (isUnionKind(kind)) return kind.members.every((member) => isHeld(member, seen));
  if (isFnKind(kind)) return kind.params.every((param) => isHeld(param, seen)) && isHeld(kind.result, seen);
  if (isRefKind(kind)) return isViewKind(kind.referent) ? isHeld(kind.referent.element, seen) : isObject(kind.referent) || isHeld(kind.referent, seen);
  if (isArrayKind(kind)) return kind.slice !== true && isHeld(kind.element, seen);
  if (!isStructKind(kind)) return false;

  // An instance of a generic struct may hold another instance of it, which is no recursion.
  const { id, args, fields } = kind.struct;
  const instance = `${id}<${args.map(typeName).join(",")}>`;
  return !seen.has(instance) && fields.every((field) => isHeld(kindOfType(field.type), new Set([...seen, instance])));
}

function sameForms(left: readonly (Kind | undefined)[], right: readonly (Kind | undefined)[]): boolean {
  return left.every((kind, index) => {
    const other = right[index];
    return kind !== undefined && other !== undefined && sameForm(kind, other);
  });
}

/** Whether two kinds have the same form, so a value of one is a value of the other with no change. */
export function sameForm(left: Kind, right: Kind): boolean {
  if (typeof left === "string" || typeof right === "string") return left === right;
  // A union of the same members is the same: each value carries the tag of its member.
  if (isUnionKind(left)) return isUnionKind(right) && left.members.length === right.members.length && left.members.every((member) => right.members.some((other) => sameForm(member, other)));
  if (isFnKind(left)) return isFnKind(right) && left.params.length === right.params.length && sameForms([...left.params, left.result], [...right.params, right.result]);
  if (isRefKind(left)) return isRefKind(right) && left.referent !== undefined && right.referent !== undefined && sameForm(left.referent, right.referent);
  if (isArrayKind(left)) return isArrayKind(right) && (left.slice === true) === (right.slice === true) && sameForm(left.element, right.element);
  // Objects of one contract are alike, whatever they refer to.
  if (isParamKind(left)) return isParamKind(right) && left.object === true && right.object === true && left.contract?.id === right.contract?.id;
  if (!isStructKind(left) || !isStructKind(right) || left.struct.id !== right.struct.id) return false;

  return left.struct.fields.length === right.struct.fields.length && left.struct.fields.every((field, index) => {
    const other = right.struct.fields[index];
    return other !== undefined && sameForm(kindOfType(field.type), kindOfType(other.type));
  });
}

/** Whether reading a value of the kind copies an array or struct, so the copy and its source change apart. */
export function isCopied(kind: Kind): boolean {
  return typeof kind !== "string" && !isRefKind(kind) && !isFnKind(kind) && !movesOnRead(kind);
}

/** The type an annotation names, when this backend holds it. */
export function annotated(type: TypeExpr): Kind | undefined {
  const kind = kindOfType(type);
  return isHeld(kind) ? kind : undefined;
}

/** What of a fn or a method decides its result type. */
export interface ResultShape {
  readonly returnType: TypeExpr | InferredType;
  readonly body: Expr;
}

/** The result type of a fn: the one it declares, or that of its body. */
export function resultKind(writer: Writer, stmt: ResultShape): Kind | undefined {
  const body = writer.types.get(stmt.body);
  if (stmt.returnType.kind !== TypeKind.Inferred) return annotated(typeIn(writer, stmt.returnType));

  return isHeld(body) ? body : undefined;
}

/** The 64-bit kinds, whose values are bigint in JavaScript. */
export const BIG: ReadonlySet<ValueKind> = new Set([ValueKind.U64, ValueKind.I64, ValueKind.USize, ValueKind.ISize]);
