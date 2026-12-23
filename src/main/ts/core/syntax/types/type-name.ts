import { ownedName } from "./owned-chain.ts";
import { FnMode, TEXT_NAME } from "../nodes/ast-kinds.ts";
import { TypeKind, type TypeExpr } from "../base/ast.ts";

/**
 * The name of a declared type for a message, such as U8, Bool, [I32; 2], or Box<U8> for a struct
 * instance. A type parameter has its own name, since it is never given a type to show.
 */
export function typeName(type: TypeExpr): string {
  if (type.kind === TypeKind.Union) return type.members.map(typeName).join(" | ");
  if (type.kind === TypeKind.Bool) return "Bool";
  if (type.kind === TypeKind.Char) return "Char";
  if (type.kind === TypeKind.Void) return "Void";
  if (type.kind === TypeKind.Sized) return type.refinement === undefined ? type.suffix : `${type.suffix} ${type.refinement.relation} ${type.refinement.value}`;
  if (type.kind === TypeKind.Struct) {
    // An owned type is shown by its own name, which stands for its type arguments too.
    if (type.owned?.[0] !== undefined) return ownedName(type.owned[0]);

    const shown = type.display ?? type.name;
    return type.args.length === 0 ? shown : `${shown}<${type.args.map(typeName).join(", ")}>`;
  }
  // A contract object is written by its contract, with mut when it was made from &mut.
  if (type.kind === TypeKind.Ref && type.referent.kind === TypeKind.Param && type.referent.object === true) return `${type.writable ? "mut " : ""}${type.referent.name}`;
  // &mut List<I32> reaches a writable object, so the mut is written once.
  if (type.kind === TypeKind.Ref && type.writable && type.referent.kind === TypeKind.Ref && type.referent.referent.kind === TypeKind.Param && type.referent.referent.object === true) return `&mut ${type.referent.referent.name}`;
  if (type.kind === TypeKind.Ref) return `${type.writable ? "&mut " : "&"}${typeName(type.referent)}`;
  if (type.kind === TypeKind.Length) return type.length.toString();
  if (type.kind === TypeKind.Fn) {
    const prefix = type.mode === FnMode.FnMut ? "&mut " : type.mode === FnMode.Fn ? "&" : "";
    return `${prefix}(${type.params.map(typeName).join(", ")}) => ${typeName(type.result)}`;
  }
  if (type.kind !== TypeKind.Array) return type.name;
  if (type.owned?.[0] !== undefined) return ownedName(type.owned[0]);

  if (type.text === true) return type.slice === true ? TEXT_NAME : `${TEXT_NAME}[${type.lengthParam ?? type.length}]`;

  return type.slice === true ? `[${typeName(type.element)}]` : `[${typeName(type.element)}; ${type.lengthParam ?? type.length}]`;
}
