import { ExprKind, TypeKind, type CallExpr, type Expr, type TypeExpr } from "../syntax/ast.ts";
import { lookup, lookupFunction, valueOf, type Scope } from "./scope.ts";
import { isStructKind } from "./types/kinds.ts";

/** The helpers that turn a method call NAME.f(...) into the plain call f(...) with the receiver as its first argument. */

/** The first argument of the plain call: a reference when the receiver is &NAME or &mut NAME, else the struct value itself. */
export function receiverArg(name: string, type: TypeExpr): Expr {
  if (type.kind === TypeKind.Ref) return { kind: ExprKind.Ref, name, indexes: [], writable: type.writable };

  return { kind: ExprKind.Identifier, name, alias: false };
}

/** The plain call that NAME.f(...) stands for, with the receiver first. first is the type of the fn's first parameter. */
export function plainCall(expr: CallExpr, receiver: string, first: TypeExpr): CallExpr {
  return { kind: ExprKind.Call, name: expr.name, typeArgs: expr.typeArgs, args: [receiverArg(receiver, first), ...expr.args] };
}

/** Whether a parameter type takes a receiver of the struct: the struct itself, or a reference to it. */
export function takesReceiver(type: TypeExpr | undefined, struct: string): boolean {
  const value = type?.kind === TypeKind.Ref ? type.referent : type;

  return value?.kind === TypeKind.Struct && value.name === struct;
}

/** The plain call that NAME.f(...) stands for at run time, as plainCallOnHeld gives it for the checker. */
export function plainCallOnValue(expr: CallExpr, receiver: string, scope: Scope): CallExpr | undefined {
  const binding = lookup(scope, receiver);
  if (binding === undefined) return undefined;

  const held = valueOf(binding.cell);
  if (!("elements" in held) || !isStructKind(held.kind)) return undefined;
  if (held.kind.struct.methods?.some((candidate) => candidate.name === expr.name) === true) return undefined;

  const first = lookupFunction(scope, expr.name)?.params[0]?.type;
  return first !== undefined && takesReceiver(first, held.kind.struct.name) ? plainCall(expr, receiver, first) : undefined;
}
