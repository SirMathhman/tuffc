// The type arguments of a call that writes none, taken from the kinds of its arguments.
import { bindTypes, substitute } from "../../syntax/types/instantiate.ts";
import { TypeKind, type CallExpr, type TypeExpr } from "../../syntax/base/ast.ts";
import { isQuery } from "../state/query.ts";
import { typeOfKind } from "../types/kind-type.ts";
import { isArrayKind, isFnKind, isParamKind, isRefKind, isStructKind, isUnionKind, ValueKind, type Kind } from "../types/base/kinds.ts";

/** The arguments the checker inferred, by the empty list of a call, which the call shares with the plain call it stands for. */
const inferred = new WeakMap<readonly TypeExpr[], readonly TypeExpr[]>();

/** The type arguments of a call: the ones written, or else the ones the checker inferred. */
export function typeArgsOf(expr: CallExpr): readonly TypeExpr[] {
  return expr.typeArgs.length > 0 ? expr.typeArgs : (inferred.get(expr.typeArgs) ?? expr.typeArgs);
}

/** Keeps the arguments inferred for a call, for the borrow check and the run. */
export function recordTypeArgs(expr: CallExpr, args: readonly TypeExpr[]): void {
  if (!isQuery()) inferred.set(expr.typeArgs, args);
}

/** What the parameter types of a call give for the type parameters, so far. A plain number is taken only when plain is set. */
interface Unifier {
  readonly names: ReadonlySet<string>;
  readonly found: Map<string, TypeExpr>;
  readonly plain: boolean;
}

function unify(type: TypeExpr, kind: Kind | undefined, into: Unifier): void {
  if (kind === undefined) return;
  if (type.kind === TypeKind.Param && type.object === true) {
    if (isParamKind(kind) && kind.contract?.id === type.contract?.id) type.contract?.args.forEach((arg, index) => unifyTypes(arg, kind.contract?.args[index], into));

    return;
  }
  if (type.kind === TypeKind.Param) {
    if (!into.names.has(type.name) || into.found.has(type.name) || (kind === ValueKind.Number && !into.plain)) return;

    const given: TypeExpr | undefined = isParamKind(kind) ? { kind: TypeKind.Param, name: kind.param, bound: kind.bound, contract: kind.contract, object: kind.object } : typeOfKind(kind);
    if (given !== undefined) into.found.set(type.name, given);

    return;
  }
  if (type.kind === TypeKind.Ref) {
    if (isRefKind(kind)) unify(type.referent, kind.referent, into);

    return;
  }
  if (type.kind === TypeKind.Fn) {
    if (!isFnKind(kind)) return;

    type.params.forEach((param, index) => unify(param, kind.params[index], into));
    unify(type.result, kind.result, into);
    return;
  }
  if (type.kind === TypeKind.Array) {
    if (!isArrayKind(kind)) return;

    unify(type.element, kind.element, into);
    const length = type.lengthParam;
    if (length !== undefined && kind.length !== undefined && into.names.has(length) && !into.found.has(length)) into.found.set(length, { kind: TypeKind.Length, length: BigInt(kind.length) });

    return;
  }
  // A union parameter takes a value of one member or of the whole union: each member finds its own struct.
  if (type.kind === TypeKind.Union) {
    for (const member of type.members) unify(member, kind, into);

    return;
  }
  if (type.kind === TypeKind.Struct) {
    const members = isUnionKind(kind) ? kind.members : [kind];
    for (const member of members) {
      if (isStructKind(member) && member.struct.id === type.id) type.args.forEach((arg, index) => unifyTypes(arg, member.struct.args[index], into));
    }
  }
}

/** Unifies a type against a type an argument's struct was built with, which is exact. */
function unifyTypes(type: TypeExpr, given: TypeExpr | undefined, into: Unifier): void {
  if (given === undefined) return;
  if (type.kind === TypeKind.Param) {
    if (into.names.has(type.name) && !into.found.has(type.name)) into.found.set(type.name, given);

    return;
  }
  if (type.kind === TypeKind.Struct && given.kind === TypeKind.Struct && type.id === given.id) {
    type.args.forEach((arg, index) => unifyTypes(arg, given.args[index], into));
    return;
  }
  if (type.kind === TypeKind.Ref && given.kind === TypeKind.Ref) unifyTypes(type.referent, given.referent, into);
  if (type.kind === TypeKind.Array && given.kind === TypeKind.Array) unifyTypes(type.element, given.element, into);
}

/**
 * What the arguments give for each type parameter. Plain numbers are read last, so a sized argument decides the parameter it
 * shares with a plain one.
 */
export function inferBindings(typeParams: readonly string[], params: readonly TypeExpr[], kinds: readonly (Kind | undefined)[]): ReadonlyMap<string, TypeExpr> {
  const names = new Set(typeParams);
  const found = new Map<string, TypeExpr>();
  for (const plain of [false, true]) {
    params.forEach((param, index) => unify(param, kinds[index], { names, found, plain }));
  }

  return found;
}

/**
 * The first parameter of a fn as a method call NAME.f(...) sees it: with the call's type arguments, or else the ones that the
 * struct NAME holds gives, in place of the type parameters.
 */
export function receiverParam(expr: CallExpr, typeParams: readonly string[], params: readonly TypeExpr[], held: Kind): TypeExpr | undefined {
  const [first] = params;
  if (first === undefined) return undefined;

  const written = typeArgsOf(expr);
  const passed: Kind = first.kind === TypeKind.Ref ? { referent: held, writable: first.writable } : held;
  return substitute(first, written.length > 0 ? bindTypes(typeParams, written) : inferBindings(typeParams, [first], [passed]));
}
