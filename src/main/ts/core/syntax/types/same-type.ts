import { TypeKind, type StructType, type TypeExpr } from "../base/ast.ts";

/** Whether a type still has a type parameter in it, which no checked type may have. */
/** The names of the type parameters that a type uses, one for each use. */
export function paramNames(type: TypeExpr): readonly string[] {
  // A contract object names a type parameter only through the type arguments of its contract.
  if (type.kind === TypeKind.Param && type.object === true) return type.contract?.args.flatMap(paramNames) ?? [];
  if (type.kind === TypeKind.Param) return [type.name];
  if (type.kind === TypeKind.Ref) return paramNames(type.referent);
  if (type.kind === TypeKind.Array) return paramNames(type.element);
  if (type.kind === TypeKind.Union) return type.members.flatMap(paramNames);
  if (type.kind === TypeKind.Struct) return type.args.flatMap(paramNames);
  if (type.kind === TypeKind.Fn) return [...type.params.flatMap(paramNames), ...paramNames(type.result)];

  return [];
}

export function containsParam(type: TypeExpr): boolean {
  if (type.kind === TypeKind.Param && type.object === true) return type.contract?.args.some(containsParam) === true;
  if (type.kind === TypeKind.Param) return true;
  if (type.kind === TypeKind.Ref) return containsParam(type.referent);
  if (type.kind === TypeKind.Array) return containsParam(type.element);
  if (type.kind === TypeKind.Union) return type.members.some(containsParam);
  if (type.kind === TypeKind.Struct) return type.params.length > 0 || type.args.some(containsParam);
  if (type.kind === TypeKind.Fn) return type.params.some(containsParam) || containsParam(type.result);

  return false;
}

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

/**
 * Whether two declared types are the same type, comparing the parts of each. A type parameter is the
 * same only as a parameter of the same name, which is how a generic body refers to its own argument.
 */
export function sameType(a: TypeExpr, b: TypeExpr): boolean {
  if (a.kind === TypeKind.Param || b.kind === TypeKind.Param) {
    return a.kind === TypeKind.Param && b.kind === TypeKind.Param && a.name === b.name && (a.object !== true || a.contract?.id === b.contract?.id);
  }
  if (a.kind === TypeKind.Struct || b.kind === TypeKind.Struct) {
    return a.kind === TypeKind.Struct && b.kind === TypeKind.Struct && sameStruct(a, b);
  }
  if (a.kind === TypeKind.Sized && b.kind === TypeKind.Sized) return a.suffix === b.suffix;
  if (a.kind === TypeKind.Length && b.kind === TypeKind.Length) return a.length === b.length;
  if (a.kind === TypeKind.Ref && b.kind === TypeKind.Ref) {
    return a.writable === b.writable && sameType(a.referent, b.referent);
  }
  if (a.kind === TypeKind.Array && b.kind === TypeKind.Array) {
    return a.length === b.length && a.slice === b.slice && a.text === b.text && sameType(a.element, b.element);
  }
  if (a.kind === TypeKind.Union && b.kind === TypeKind.Union) {
    return a.members.every((member) => b.members.some((other) => sameType(member, other))) &&
      b.members.every((member) => a.members.some((other) => sameType(member, other)));
  }

  if (a.kind === TypeKind.Void || b.kind === TypeKind.Void) return a.kind === b.kind;

  if (a.kind === TypeKind.Char || b.kind === TypeKind.Char) return a.kind === b.kind;

  return a.kind === TypeKind.Bool && b.kind === TypeKind.Bool;
}
