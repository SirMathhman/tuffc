// How a value looks through a shared path, as a method that does not take &mut this sees its struct's fields: every &mut in
// it, at any depth, is only a &. A struct that loses a &mut this way is marked, so it is not taken as the declared struct.
import { TypeKind, type StructType, type TypeExpr } from "../../syntax/base/ast.ts";
import { FnMode } from "../../syntax/nodes/ast-kinds.ts";
import { isArrayKind, isFnKind, isRefKind, isStructKind, isUnionKind, type Kind } from "./base/kinds.ts";
import { resolveStruct } from "./this-result.ts";
import { kindOfType } from "./type-test.ts";

function sharedStruct(type: StructType): StructType {
  const struct = resolveStruct(type);
  const fields = struct.fields.map((field) => {
    const seen = sharedType(field.type);
    return seen === field.type ? field : { ...field, type: seen };
  });
  if (fields.every((field, index) => field === struct.fields[index])) return type;

  return { ...struct, fields, resolution: undefined, shared: true };
}

/** The type seen through a shared path, which is the type itself when it holds no &mut. */
function sharedType(type: TypeExpr): TypeExpr {
  if (type.kind === TypeKind.Ref) {
    const referent = sharedType(type.referent);
    return !type.writable && referent === type.referent ? type : { ...type, referent, writable: false };
  }
  if (type.kind === TypeKind.Array) {
    const element = sharedType(type.element);
    return element === type.element ? type : { ...type, element };
  }
  if (type.kind === TypeKind.Union) {
    const members = type.members.map(sharedType);
    return members.every((member, index) => member === type.members[index]) ? type : { ...type, members };
  }

  return type.kind === TypeKind.Struct ? sharedStruct(type) : type;
}

/** The kind seen through a shared path. */
export function sharedKind(kind: Kind): Kind {
  if (isRefKind(kind)) return { referent: kind.referent === undefined ? undefined : sharedKind(kind.referent), writable: false };
  if (isArrayKind(kind)) return { ...kind, element: sharedKind(kind.element) };
  if (isUnionKind(kind)) return { members: kind.members.map(sharedKind) };

  return isStructKind(kind) ? { struct: sharedStruct(kind.struct) } : kind;
}

/** Whether a value of this kind holds a struct that lost a &mut to the shared view. */
export function holdsSharedView(kind: Kind): boolean {
  if (isStructKind(kind)) return kind.struct.shared === true;
  if (isArrayKind(kind)) return holdsSharedView(kind.element);
  if (isUnionKind(kind)) return kind.members.some(holdsSharedView);

  return isRefKind(kind) && kind.referent !== undefined && holdsSharedView(kind.referent);
}

/** Whether a value of this kind holds something that may write: a &mut, or a &mut function. A type parameter is not known to. */
export function holdsWritable(kind: Kind): boolean {
  if (isRefKind(kind)) return kind.writable || (kind.referent !== undefined && holdsWritable(kind.referent));
  if (isArrayKind(kind)) return holdsWritable(kind.element);
  if (isUnionKind(kind)) return kind.members.some(holdsWritable);
  if (isFnKind(kind)) return kind.mode === FnMode.FnMut;

  return isStructKind(kind) && kind.struct.fields.some((field) => holdsWritable(kindOfType(field.type)));
}
