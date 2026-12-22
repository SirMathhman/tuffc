import { FILES, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { FnMode } from "../../syntax/ast-kinds.ts";
import { TypeKind, type CallExpr, type LambdaExpr } from "../../syntax/ast.ts";
import { labelResult } from "../types/this-result.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { bindTypes, substitute } from "../../syntax/types/instantiate.ts";
import { arityMismatch, unknownFunction } from "./call-errors.ts";
import { plainCallOnValue } from "./receiver-call.ts";
import { evaluateMethodCall } from "./method-call.ts";
import { annotateArgument, childScope, isFnCell, lookup, lookupFunction, lookupLocalFunction, spendStep, toCell, type Binding, type FunctionDef, type Scope } from "../scope.ts";
import { type FnValue, type Value } from "../types/operate.ts";
import { annotate, kindOfType } from "../types/type-test.ts";
import type { FnKind } from "../types/kinds.ts";
import { closureMode } from "./fn-mode.ts";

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
  if (declared === undefined) return callFnValue(source, expr, scope, evaluateExpr);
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

/** A declared fn used as a value. Its call runs the body with the arguments it is given. */
export function fnValueOf(def: FunctionDef, evaluateExpr: EvaluateExpr): FnValue {
  const kind: FnKind = {
    params: def.params.map((param) => kindOfType(param.type)),
    result: def.returnType.kind === TypeKind.Inferred ? undefined : kindOfType(def.returnType),
    mode: FnMode.Fn,
  };

  return { kind, call: (source, args) => invokeDef(source, def, args, evaluateExpr) };
}

/**
 * A closure, which sees the names of the scope it was written in by reference. Its mode is read from the names its body
 * writes: FnMut when it writes one of them.
 */
export function lambdaValue(expr: LambdaExpr, scope: Scope, evaluateExpr: EvaluateExpr): FnValue {
  const def: FunctionDef = { typeParams: [], params: expr.params, returnType: { kind: TypeKind.Inferred }, body: expr.body, scope };
  const mode = closureMode(expr.params.map((param) => param.name), expr.body, (name) => lookup(scope, name) !== undefined);
  const kind: FnKind = { params: expr.params.map((param) => kindOfType(param.type)), result: undefined, mode };

  return { kind, call: (source, args) => invokeDef(source, def, args, evaluateExpr) };
}

/** Runs a function's body with arguments that are already evaluated. The caller has checked how many there are. */
function invokeDef(source: string, def: FunctionDef, args: readonly Value[], evaluateExpr: EvaluateExpr): Result<Value, InterpretTuffError> {
  const bindings = new Map<string, Binding>();
  for (const [index, param] of def.params.entries()) {
    const value = args[index];
    if (value === undefined) continue;

    const given = annotateArgument(source, param.type, value);
    if (!given.ok) return given;

    bindings.set(param.name, { mutable: false, cell: toCell(given.value, kindOfType(param.type)) });
  }

  const body = evaluateExpr(source, def.body, { ...childScope(def.scope), bindings, typeArgs: new Map(), fnScope: true });
  if (!body.ok) return body;

  if (def.returnType.kind === TypeKind.Inferred) return ok(body.value);

  return annotate(source, def.returnType, body.value);
}

/** Runs a call whose name holds a function value, such as func(3, 4) after let func = add;. */
function callFnValue(source: string, expr: CallExpr, scope: Scope, evaluateExpr: EvaluateExpr): Result<Value, InterpretTuffError> {
  const binding = lookup(scope, expr.name);
  const cell = binding?.cell;
  if (cell === undefined || !isFnCell(cell)) return err(unknownFunction(FILES.evaluate, source, expr.name));
  if (expr.args.length !== cell.kind.params.length) {
    return err(arityMismatch(FILES.evaluate, source, expr.name, cell.kind.params.length, expr.args.length));
  }

  const args: Value[] = [];
  for (const argument of expr.args) {
    const value = evaluateExpr(source, argument, scope);
    if (!value.ok) return value;

    args.push(value.value);
  }

  return cell.call(source, args);
}
