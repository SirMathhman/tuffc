import { FnMode } from "../ast-kinds.ts";
import { TypeKind, type TypeExpr } from "../ast.ts";

/**
 * The name of a declared type for a message, such as U8, Bool, [I32; 2], or Box<U8> for a struct
 * instance. A type parameter has its own name, since it is never given a type to show.
 */
export function typeName(type: TypeExpr): string {
  if (type.kind === TypeKind.Union) return type.members.map(typeName).join(" | ");
  if (type.kind === TypeKind.Bool) return "Bool";
  if (type.kind === TypeKind.Void) return "Void";
  if (type.kind === TypeKind.Sized) return type.suffix;
  if (type.kind === TypeKind.Struct) {
    const shown = type.display ?? type.name;
    return type.args.length === 0 ? shown : `${shown}<${type.args.map(typeName).join(", ")}>`;
  }
  if (type.kind === TypeKind.Ref) return `${type.writable ? "&mut " : "&"}${typeName(type.referent)}`;
  if (type.kind === TypeKind.Length) return type.length.toString();
  if (type.kind === TypeKind.Fn) {
    const prefix = type.mode === FnMode.FnMut ? "&mut " : type.mode === FnMode.Fn ? "&" : "";
    return `${prefix}(${type.params.map(typeName).join(", ")}) => ${typeName(type.result)}`;
  }
  if (type.kind !== TypeKind.Array) return type.name;

  return `[${typeName(type.element)}; ${type.lengthParam ?? type.length}]`;
}
