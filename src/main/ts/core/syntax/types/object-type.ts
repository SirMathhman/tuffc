// The type of a contract object, such as List<I32>: a reference to some type that satisfies the contract. Which type that is
// is not known, so what it refers to is written as a type parameter bounded by the contract.
import { TypeKind, type Contract, type ParamType, type RefType, type TypeExpr } from "../base/ast.ts";
import { typeName } from "./type-name.ts";

/** What a contract object refers to. Its name carries the type arguments, so objects of List<I32> and List<U8> differ. */
function objectReferent(contract: Contract): ParamType {
  const args = contract.args.length === 0 ? "" : `<${contract.args.map(typeName).join(", ")}>`;
  return { kind: TypeKind.Param, name: `${contract.name}${args}`, bound: contract.name, contract, object: true };
}

/** The type of a contract object, writable when it was made from &mut. */
export function objectType(contract: Contract, writable: boolean): RefType {
  return { kind: TypeKind.Ref, referent: objectReferent(contract), writable };
}

/** Whether a type is a contract object. */
export function isObjectType(type: TypeExpr): type is RefType {
  return type.kind === TypeKind.Ref && type.referent.kind === TypeKind.Param && type.referent.object === true;
}
