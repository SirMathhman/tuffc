import { TypeKind, type StructType, type TypeExpr } from "../ast.ts";

/** The type that each type parameter stands for, by its name. */
type Bindings = ReadonlyMap<string, TypeExpr>;

/**
 * The instance of a generic struct for the given type arguments: each field has each parameter
 * replaced by its argument. The arguments are given in the order of the parameters.
 */
export function instantiate(template: StructType, args: readonly TypeExpr[]): StructType {
  const bindings = new Map<string, TypeExpr>();
  template.params.forEach((name, index) => {
    const arg = args[index];
    if (arg !== undefined) bindings.set(name, arg);
  });

  return {
    kind: TypeKind.Struct,
    name: template.name,
    id: template.id,
    params: [],
    args,
    template,
    fields: template.fields.map((field) => ({ ...field, type: substitute(field.type, bindings) })),
  };
}

/** The type with each type parameter in it replaced by the type bound to it. */
export function substitute(type: TypeExpr, bindings: Bindings): TypeExpr {
  if (type.kind === TypeKind.Param) return bindings.get(type.name) ?? type;
  if (type.kind === TypeKind.Ref) return { ...type, referent: substitute(type.referent, bindings) };
  if (type.kind === TypeKind.Array) return { ...type, element: substitute(type.element, bindings) };
  if (type.kind === TypeKind.Union) return { ...type, members: type.members.map((member) => substitute(member, bindings)) };
  // An instance inside a generic declaration is rebuilt from its template with the new arguments.
  if (type.kind === TypeKind.Struct && type.template !== undefined) {
    return instantiate(type.template, type.args.map((arg) => substitute(arg, bindings)));
  }

  return type;
}
