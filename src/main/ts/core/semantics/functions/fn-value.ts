// Function values at run time: a declared fn or a closure used as a value, whose call runs its body.
import { TypeKind, type LambdaExpr } from "../../syntax/base/ast.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { runFn } from "../calls/evaluate-call.ts";
import { lookup, lookupFunction, type FunctionDef, type Scope } from "../state/scope.ts";
import type { FnKind } from "../types/base/kinds.ts";
import { type FnValue } from "../types/base/operate.ts";
import { kindOfType } from "../types/type-test.ts";
import { substitute } from "../../syntax/types/instantiate.ts";
import { modeOfWrites, writesThrough } from "../state/writes.ts";
import { lambdaParams } from "../calls/lambda-params.ts";

/** The names a declared fn writes, directly or through the fns it calls. visiting holds the fns already read, so a cycle ends. */
function writesOfDef(def: FunctionDef, visiting: Set<FunctionDef>): Set<string> {
  visiting.add(def);
  return writesThrough(def.body, (callee) => {
    const next = lookupFunction(def.scope, callee);
    return next === undefined || visiting.has(next) ? undefined : writesOfDef(next, visiting);
  });
}

/** A declared fn used as a value. Its mode comes from the names it writes, and its call runs the body with the arguments given. */
export function fnValueOf(def: FunctionDef, evaluateExpr: EvaluateExpr, owners: Scope = def.scope): FnValue {
  const mode = modeOfWrites(writesOfDef(def, new Set()), def.params.map((param) => param.name), (name) => lookup(def.scope, name) !== undefined);
  const kind: FnKind = {
    params: def.params.map((param) => kindOfType(param.type)),
    result: def.returnType.kind === TypeKind.Inferred ? undefined : kindOfType(def.returnType),
    mode,
  };

  return { kind, call: (source, args) => runFn(source, def, args, def.scope.typeArgs, evaluateExpr, true, owners) };
}

/**
 * A closure, which sees the names of the scope it was written in by reference. Its mode is FnMut when it writes one of
 * them, directly or through a fn it calls.
 */
export function lambdaValue(expr: LambdaExpr, scope: Scope, evaluateExpr: EvaluateExpr): FnValue {
  // The checker rejects a closure whose parameters have no type, so every parameter here has one.
  // A closure written in a generic fn names its type parameters, which stand for the types of the call that runs it.
  const params = (lambdaParams(expr) ?? []).map((param) => ({ name: param.name, type: substitute(param.type, scope.typeArgs) }));
  const result = expr.result === undefined ? undefined : substitute(expr.result, scope.typeArgs);
  const def: FunctionDef = { typeParams: [], params, returnType: result ?? { kind: TypeKind.Inferred }, body: expr.body, scope };
  const writes = writesThrough(expr.body, (callee) => {
    const next = lookupFunction(scope, callee);
    return next === undefined ? undefined : writesOfDef(next, new Set());
  });
  const mode = modeOfWrites(writes, params.map((param) => param.name), (name) => lookup(scope, name) !== undefined);
  const kind: FnKind = { params: params.map((param) => kindOfType(param.type)), result: result === undefined ? undefined : kindOfType(result), mode };

  return { kind, call: (source, args) => runFn(source, def, args, scope.typeArgs, evaluateExpr) };
}
