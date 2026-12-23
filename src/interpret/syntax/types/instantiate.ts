import { TypeKind, type ArrayType, type StructType, type TypeExpr } from "../ast.ts";
import { objectType } from "./object-type.ts";

/** The type that each type parameter stands for, by its name. */
export type Bindings = ReadonlyMap<string, TypeExpr>;

/** Pairs each type parameter name with the argument given for it, in order. */
export function bindTypes(names: readonly string[], args: readonly TypeExpr[]): Bindings {
  const bindings = new Map<string, TypeExpr>();
  names.forEach((name, index) => {
    const arg = args[index];
    if (arg !== undefined) bindings.set(name, arg);
  });

  return bindings;
}

/**
 * The instance of a generic struct for the given type arguments: each field has each parameter
 * replaced by its argument. The arguments are given in the order of the parameters.
 */
export function instantiate(template: StructType, args: readonly TypeExpr[]): StructType {
  const bindings = bindTypes(template.params, args);

  return {
    kind: TypeKind.Struct,
    name: template.name,
    id: template.id,
    params: [],
    args,
    copy: template.copy,
    template,
    satisfied: template.satisfied,
    fields: template.fields.map((field) => ({ ...field, type: substitute(field.type, bindings) })),
    methods: template.methods?.map((method) => ({
      ...method,
      receiver: method.receiver === undefined ? undefined : { ...method.receiver, type: substitute(method.receiver.type, bindings) },
      params: method.params.map((param) => ({ ...param, type: substitute(param.type, bindings) })),
      returnType: substitute(method.returnType, bindings),
    })),
  };
}

/** The type with each type parameter in it replaced by the type bound to it. */
export function substitute(type: TypeExpr, bindings: Bindings): TypeExpr {
  if (type.kind === TypeKind.Param && type.object === true && type.contract !== undefined) return objectType({ ...type.contract, args: type.contract.args.map((arg) => substitute(arg, bindings)) }, false).referent;
  if (type.kind === TypeKind.Param) return bindings.get(type.name) ?? type;
  if (type.kind === TypeKind.Ref) return { ...type, referent: substitute(type.referent, bindings) };
  if (type.kind === TypeKind.Array) return substituteArray(type, bindings);
  if (type.kind === TypeKind.Fn) return { ...type, params: type.params.map((param) => substitute(param, bindings)), result: substitute(type.result, bindings) };
  if (type.kind === TypeKind.Union) return { ...type, members: type.members.map((member) => substitute(member, bindings)) };
  if (type.kind === TypeKind.Struct) return substituteStruct(type, bindings);

  return type;
}

/**
 * An array type with its element replaced, and its length parameter replaced by the length it is given. A length parameter given
 * a parameter of the calling fn takes that parameter's name, so the caller's length is the same length. Any other argument
 * leaves the parameter, so the bound check reports it.
 */
function substituteArray(type: ArrayType, bindings: Bindings): ArrayType {
  const element = substitute(type.element, bindings);
  const given = type.lengthParam === undefined ? undefined : bindings.get(type.lengthParam);
  if (given?.kind === TypeKind.Length) return { kind: TypeKind.Array, element, length: given.length, owned: type.owned, text: type.text };
  if (given?.kind === TypeKind.Param) return { kind: TypeKind.Array, element, length: 0n, lengthParam: given.name, owned: type.owned, text: type.text };

  return { ...type, element };
}

/**
 * A struct type with its parameters replaced. An instance inside a generic declaration is rebuilt from
 * its template with the new arguments, and any other struct is returned as it is.
 */
export function substituteStruct(type: StructType, bindings: Bindings): StructType {
  if (type.template === undefined) return type;

  return { ...instantiate(type.template, type.args.map((arg) => substitute(arg, bindings))), owned: type.owned };
}
