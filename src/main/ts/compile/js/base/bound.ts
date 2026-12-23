// Inside an instance of a generic, reads the types the check recorded with each type parameter replaced by what is bound to it.
import { isArrayKind, isFnKind, isParamKind, isRefKind, isStructKind, isUnionKind, sameKind, type ArrayKind, type Kind } from "../../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { instantiate, substitute, substituteStruct, type Bindings } from "../../../core/syntax/types/instantiate.ts";
import { TypeKind, type StructType, type TypeExpr } from "../../../core/syntax/base/ast.ts";
import type { Writer } from "./writer.ts";

/** The type with the parameters of the instance being written replaced. */
export function typeIn(writer: Writer, type: TypeExpr): TypeExpr {
  return writer.bindings.size === 0 ? type : substitute(type, writer.bindings);
}

/** Whether the type of a let names a parameter that the instance binds, but that the fn being written cannot see. */
export function seesUnbound(writer: Writer, type: TypeExpr): boolean {
  return writer.bindings.size > 0 && annotationNames(substitute(type, writer.lets), writer.bindings);
}

function annotationNames(type: TypeExpr, bindings: Bindings): boolean {
  if (type.kind === TypeKind.Param) return bindings.has(type.name);
  if (type.kind === TypeKind.Ref) return annotationNames(type.referent, bindings);
  if (type.kind === TypeKind.Array) return annotationNames(type.element, bindings);
  if (type.kind === TypeKind.Union) return type.members.some((member) => annotationNames(member, bindings));
  if (type.kind === TypeKind.Fn) return [...type.params, type.result].some((part) => annotationNames(part, bindings));

  return type.kind === TypeKind.Struct && type.args.some((arg) => annotationNames(arg, bindings));
}

function boundArray(kind: ArrayKind, bindings: Bindings): Kind {
  const element = boundKind(kind.element, bindings);
  const given = kind.lengthParam === undefined ? undefined : bindings.get(kind.lengthParam);
  if (given?.kind !== TypeKind.Length) return { ...kind, element };

  return { ...kind, element, length: Number(given.length), lengthParam: undefined };
}

/**
 * A struct with each type parameter replaced. The struct that a generic struct-fn builds has no template, so it becomes the
 * instance of itself for the bindings, when a field names one of them.
 */
function boundStruct(struct: StructType, bindings: Bindings): StructType {
  if (struct.template !== undefined || !struct.fields.some((field) => annotationNames(field.type, bindings))) return substituteStruct(struct, bindings);

  return instantiate({ ...struct, params: [...bindings.keys()] }, [...bindings.values()]);
}

/** The kind with each type parameter in it replaced. */
export function boundKind(kind: Kind, bindings: Bindings): Kind {
  if (bindings.size === 0 || typeof kind === "string") return kind;
  if (isParamKind(kind)) {
    const given = kind.object === true ? undefined : bindings.get(kind.param);
    return given === undefined ? kind : kindOfType(given);
  }
  if (isRefKind(kind)) return kind.referent === undefined ? kind : { ...kind, referent: boundKind(kind.referent, bindings) };
  if (isArrayKind(kind)) return boundArray(kind, bindings);
  if (isFnKind(kind)) return { ...kind, params: kind.params.map((param) => boundKind(param, bindings)), result: kind.result === undefined ? undefined : boundKind(kind.result, bindings) };
  if (isStructKind(kind)) return { ...kind, struct: boundStruct(kind.struct, bindings) };
  if (!isUnionKind(kind)) return kind;

  const members = kind.members.map((member) => boundKind(member, bindings)).filter((member, index, all) => all.findIndex((other) => sameKind(member, other)) === index);
  const [only] = members;
  return members.length === 1 && only !== undefined ? only : { ...kind, members };
}
