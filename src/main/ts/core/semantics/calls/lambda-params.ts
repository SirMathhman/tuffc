// The parameter types of each closure. A parameter written without a type takes it from the function type of the parameter that
// the closure is passed to: the checker records it here, and the run reads it.
import { ExprKind, TypeKind, type Expr, type FnParam, type LambdaExpr, type TypeExpr } from "../../syntax/base/ast.ts";
import { paramNames } from "../../syntax/types/same-type.ts";
import { isQuery } from "../state/query.ts";

/** The types the checker gave the parameters of closures that leave some unwritten. */
const recorded = new WeakMap<LambdaExpr, readonly FnParam[]>();

/** Whether an expression is a closure with a parameter whose type is not written. */
export function isUntypedClosure(expr: Expr): boolean {
  return expr.kind === ExprKind.Lambda && expr.params.some((param) => param.type === undefined);
}

/** The typed parameters of a closure, or undefined when one has no written type and nothing gave it one. */
export function lambdaParams(expr: LambdaExpr): readonly FnParam[] | undefined {
  const known = recorded.get(expr);
  if (known !== undefined) return known;

  const written = expr.params.flatMap((param) => (param.type === undefined ? [] : [{ name: param.name, type: param.type }]));
  return written.length === expr.params.length ? written : undefined;
}

/**
 * Gives the unwritten parameter types of a closure argument from the function type of its parameter. unbound names the type
 * parameters of the callee that nothing has given yet: a type that still holds one is not known, and is left unrecorded.
 */
export function typeClosure(argument: Expr, type: TypeExpr, unbound: ReadonlySet<string>): void {
  if (argument.kind !== ExprKind.Lambda || !isUntypedClosure(argument)) return;
  if (type.kind !== TypeKind.Fn || type.params.length !== argument.params.length) return;

  const params = argument.params.flatMap((param, index) => {
    const given = param.type ?? type.params[index];
    if (given === undefined || (param.type === undefined && paramNames(given).some((name) => unbound.has(name)))) return [];

    return [{ name: param.name, type: given }];
  });
  if (params.length === argument.params.length && !isQuery()) recorded.set(argument, params);
}
