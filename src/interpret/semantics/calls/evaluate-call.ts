import { FILES, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { TypeKind, type CallExpr } from "../../syntax/ast.ts";
import { labelResult } from "../types/this-result.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { bindTypes, substitute } from "../../syntax/types/instantiate.ts";
import { arityMismatch, unknownFunction } from "./call-errors.ts";
import { plainCallOnValue } from "./receiver-call.ts";
import { evaluateMethodCall } from "./method-call.ts";
import { annotateArgument, childScope, lookupFunction, lookupLocalFunction, spendStep, toCell, type Binding, type Scope } from "../scope.ts";
import { type Value } from "../types/operate.ts";
import { annotate, kindOfType } from "../types/type-test.ts";

/**
 * Runs a call. The arguments are evaluated in order in the caller's scope, then the body
 * runs in a new scope inside the function's own scope. Each call spends one step.
 */
export function evaluateCall(
  source: string,
  expr: CallExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  if (expr.receiver !== undefined) return evaluateReceiverCall(source, expr, expr.receiver, scope, evaluateExpr);

  const spent = spendStep(source, scope);
  if (spent !== undefined) return err(spent);

  const declared = expr.local === true ? lookupLocalFunction(scope, expr.name) : lookupFunction(scope, expr.name);
  if (declared === undefined) return err(unknownFunction(FILES.evaluate, source, expr.name));
  if (expr.args.length !== declared.params.length) {
    return err(arityMismatch(FILES.evaluate, source, expr.name, declared.params.length, expr.args.length));
  }

  // The type arguments are resolved in the caller's scope, since they may name its own type parameters.
  const typeArgs = bindTypes(declared.typeParams, expr.typeArgs.map((arg) => substitute(arg, scope.typeArgs)));
  const bindings = new Map<string, Binding>();
  for (const [index, param] of declared.params.entries()) {
    const argument = expr.args[index];
    if (argument === undefined) continue;

    const value = evaluateExpr(source, argument, scope);
    if (!value.ok) return value;

    const type = substitute(param.type, typeArgs);
    const given = annotateArgument(source, type, value.value);
    if (!given.ok) return given;

    bindings.set(param.name, { mutable: false, cell: toCell(given.value, kindOfType(type)) });
  }

  const body = evaluateExpr(source, declared.body, { ...childScope(declared.scope), bindings, typeArgs, fnScope: true });
  if (!body.ok) return body;

  // A method without a return type has the type of its body, which is not checked against a declared type at run time.
  if (declared.returnType.kind === TypeKind.Inferred) return ok(body.value);

  const result = declared.thisResult === true ? labelResult(body.value, declared.returnType) : body.value;
  return annotate(source, substitute(declared.returnType, typeArgs), result);
}

/**
 * Runs NAME.f(...). When the struct that NAME holds has no method f, and a fn f takes a reference to that struct first,
 * the call is the plain call f(&NAME, ...). Otherwise it is a method of the struct.
 */
function evaluateReceiverCall(
  source: string,
  expr: CallExpr,
  receiver: string,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  const plain = plainCallOnValue(expr, receiver, scope);
  if (plain !== undefined) return evaluateCall(source, plain, scope, evaluateExpr);

  return evaluateMethodCall(source, expr, receiver, scope, evaluateExpr);
}
