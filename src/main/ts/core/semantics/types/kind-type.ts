// The type that writes a kind, where one does.
import { TypeKind, type TypeExpr } from "../../syntax/base/ast.ts";
import { arrayType } from "../../syntax/types/array-type.ts";
import { isArrayKind, isFnKind, isParamKind, isRefKind, isSizedKind, isStructKind, isUnionKind, suffixOf, ValueKind, type Kind } from "./base/kinds.ts";

/**
 * The type of a value of this kind, or undefined when the kind does not name a type, such as an array
 * of unknown length or a reference of unknown referent. A plain number has the type I32 in a bare this.
 */
export function typeOfKind(kind: Kind | undefined): TypeExpr | undefined {
  if (kind === undefined) return undefined;
  if (kind === ValueKind.Number) return { kind: TypeKind.Sized, suffix: "I32" };
  if (kind === ValueKind.Boolean) return { kind: TypeKind.Bool };
  if (kind === ValueKind.Char) return { kind: TypeKind.Char };
  if (kind === ValueKind.Void) return { kind: TypeKind.Void };
  if (typeof kind === "string") return isSizedKind(kind) ? { kind: TypeKind.Sized, suffix: suffixOf(kind) } : undefined;
  if (isStructKind(kind)) return kind.struct;
  if (isFnKind(kind)) {
    const params = kind.params.flatMap((param) => typeOfKind(param) ?? []);
    const result = typeOfKind(kind.result);
    return result === undefined || params.length !== kind.params.length ? undefined : { kind: TypeKind.Fn, mode: kind.mode, params, result };
  }
  // A generic body knows a parameter only by name, which the instance of its struct replaces.
  if (isParamKind(kind)) return { kind: TypeKind.Param, name: kind.param, bound: kind.bound, contract: kind.contract, object: kind.object };
  if (isArrayKind(kind)) {
    const element = typeOfKind(kind.element);
    if (element !== undefined && kind.slice === true) return arrayType({ text: kind.text }, element, { slice: true });
    if (element !== undefined && kind.lengthParam !== undefined) return arrayType({ text: kind.text }, element, { lengthParam: kind.lengthParam });
    if (element === undefined || kind.length === undefined) return undefined;

    return arrayType({ text: kind.text }, element, { length: BigInt(kind.length) });
  }
  if (isRefKind(kind)) {
    const referent = typeOfKind(kind.referent);
    return referent === undefined ? undefined : { kind: TypeKind.Ref, referent, writable: kind.writable };
  }
  if (isUnionKind(kind)) {
    const members = kind.members.map((member) => typeOfKind(member));
    const known = members.filter((member): member is TypeExpr => member !== undefined);
    return known.length === members.length ? { kind: TypeKind.Union, members: known } : undefined;
  }

  return undefined;
}
