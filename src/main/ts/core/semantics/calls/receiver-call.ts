import { ExprKind, TypeKind, type CallExpr, type Expr, type TypeExpr } from "../../syntax/base/ast.ts";
import { isRefValue } from "../types/base/operate.ts";
import { lookup, lookupFunction, valueOf, type Scope } from "../state/scope.ts";
import { compatibleKinds, isStructKind, type Kind } from "../types/base/kinds.ts";
import { kindOfType } from "../types/type-test.ts";
import { receiverParam } from "./infer-type-args.ts";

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

/**
 * Whether a parameter type takes a receiver of this kind. The receiver is passed as the call passes an argument: as a reference
 * when the parameter is one, so the receiver fits the parameter by the same rule as any argument.
 */
export function takesReceiver(type: TypeExpr | undefined, held: Kind): boolean {
  if (type === undefined) return false;

  const passed: Kind = type.kind === TypeKind.Ref ? { referent: held, writable: type.writable } : held;
  return compatibleKinds(kindOfType(type), passed);
}

/** The plain call that NAME.f(...) stands for at run time, as plainCallOnHeld gives it for the checker. */
export function plainCallOnValue(expr: CallExpr, receiver: string, scope: Scope): CallExpr | undefined {
  const binding = lookup(scope, receiver);
  if (binding === undefined) return undefined;

  const held = valueOf(binding.cell);
  if (isRefValue(held)) return undefined;
  if (isStructKind(held.kind) && held.kind.struct.methods?.some((candidate) => candidate.name === expr.name) === true) return undefined;

  const declared = lookupFunction(scope, expr.name);
  const first = declared === undefined ? undefined : receiverParam(expr, declared.typeParams, declared.params.map((param) => param.type), held.kind);
  return first !== undefined && takesReceiver(first, held.kind) ? plainCall(expr, receiver, first) : undefined;
}
