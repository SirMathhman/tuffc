import { ExprKind, TypeKind, type CallExpr, type FnParam, type RefExpr } from "../syntax/ast.ts";
import { lookup, lookupFunction, valueOf, type Scope } from "./scope.ts";
import { isStructKind } from "./types/kinds.ts";

/** The helpers that turn a method call NAME.f(...) into the plain call f(&NAME, ...), which the checker and the run share. */

/** The shared reference to the name, which a receiver passes as its first argument. */
export function receiverRef(name: string): RefExpr {
  return { kind: ExprKind.Ref, name, indexes: [], writable: false };
}

/** The plain call f(&NAME, ...) that NAME.f(...) stands for. */
export function plainCall(expr: CallExpr, receiver: string): CallExpr {
  return { kind: ExprKind.Call, name: expr.name, typeArgs: expr.typeArgs, args: [receiverRef(receiver), ...expr.args] };
}

/** Whether a parameter is a reference to a struct of the given name, which a receiver of that struct is passed as. */
export function takesReceiver(param: FnParam | undefined, struct: string): boolean {
  return param?.type.kind === TypeKind.Ref && param.type.referent.kind === TypeKind.Struct && param.type.referent.name === struct;
}

/** The plain call that NAME.f(...) stands for at run time, as plainCallOnHeld gives it for the checker. */
export function plainCallOnValue(expr: CallExpr, receiver: string, scope: Scope): CallExpr | undefined {
  const binding = lookup(scope, receiver);
  if (binding === undefined) return undefined;

  const held = valueOf(binding.cell);
  if (!("elements" in held) || !isStructKind(held.kind)) return undefined;
  if (held.kind.struct.methods?.some((candidate) => candidate.name === expr.name) === true) return undefined;

  const declared = lookupFunction(scope, expr.name);
  return declared !== undefined && takesReceiver(declared.params[0], held.kind.struct.name) ? plainCall(expr, receiver) : undefined;
}
