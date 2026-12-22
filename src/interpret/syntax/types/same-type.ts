import { TypeKind, type StructType, type TypeExpr } from "../ast.ts";

/**
 * Whether two struct types are the same type: the same declaration, with the same type
 * arguments. Two instances of one generic struct differ when their arguments differ.
 */
export function sameStruct(a: StructType, b: StructType): boolean {
  return a.id === b.id && a.args.length === b.args.length && a.args.every((arg, index) => {
    const other = b.args[index];
    return other !== undefined && sameType(arg, other);
  });
}

/** Whether two declared types are the same type, comparing the parts of each. */
export function sameType(a: TypeExpr, b: TypeExpr): boolean {
  if (a.kind === TypeKind.Struct || b.kind === TypeKind.Struct) {
    return a.kind === TypeKind.Struct && b.kind === TypeKind.Struct && sameStruct(a, b);
  }
  if (a.kind === TypeKind.Sized && b.kind === TypeKind.Sized) return a.suffix === b.suffix;
  if (a.kind === TypeKind.Ref && b.kind === TypeKind.Ref) {
    return a.writable === b.writable && sameType(a.referent, b.referent);
  }
  if (a.kind === TypeKind.Array && b.kind === TypeKind.Array) {
    return a.length === b.length && sameType(a.element, b.element);
  }
  if (a.kind === TypeKind.Union && b.kind === TypeKind.Union) {
    return a.members.every((member) => b.members.some((other) => sameType(member, other))) &&
      b.members.every((member) => a.members.some((other) => sameType(member, other)));
  }

  return a.kind === TypeKind.Bool && b.kind === TypeKind.Bool;
}
