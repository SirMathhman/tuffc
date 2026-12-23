// The types whose values the compiled code can hold so far.
import { TypeKind, type TypeExpr } from "../syntax/ast.ts";

/** A number, boolean, char, or Void, or an array, reference, union, or plain struct of these. */
export function isValueType(type: TypeExpr): boolean {
  if (type.kind === TypeKind.Sized || type.kind === TypeKind.Bool || type.kind === TypeKind.Char || type.kind === TypeKind.Void) return true;
  if (type.kind === TypeKind.Array) return isValueType(type.element);
  if (type.kind === TypeKind.Ref) return isValueType(type.referent);
  if (type.kind === TypeKind.Fn || type.kind === TypeKind.Param || type.kind === TypeKind.Length) return true;
  if (type.kind === TypeKind.Union) return type.members.every(isValueType);

  return type.kind === TypeKind.Struct && type.methods === undefined && type.fromFn !== true;
}
