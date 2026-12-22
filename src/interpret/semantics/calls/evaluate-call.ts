import { FILES, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { TypeKind, type CallExpr } from "../../syntax/ast.ts";
import { labelResult } from "../types/this-result.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { bindTypes, substitute, type Bindings } from "../../syntax/types/instantiate.ts";
import { arityMismatch, tooDeepCalls, unknownFunction } from "./call-errors.ts";
import { plainCallOnValue } from "./receiver-call.ts";
import { evaluateMethodCall } from "./method-call.ts";
import { annotateArgument, childScope, dropOwnerOf, isFnCell, lookup, lookupFunction, lookupLocalFunction, spendStep, toCell, valueOf, type Binding, type FunctionDef, type Scope } from "../scope.ts";
import { type Value } from "../types/operate.ts";
import { movedReads } from "../move-reads.ts";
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
  if (declared === undefined) return callFnValue(source, expr, scope, evaluateExpr);
  if (expr.args.length !== declared.params.length) {
    return err(arityMismatch(FILES.evaluate, source, expr.name, declared.params.length, expr.args.length));
  }

  // The type arguments are resolved in the caller's scope, since they may name its own type parameters.
  const typeArgs = bindTypes(declared.typeParams, expr.typeArgs.map((arg) => substitute(arg, scope.typeArgs)));
  const values: Value[] = [];
  for (const argument of expr.args) {
    const value = evaluateExpr(source, argument, scope);
    if (!value.ok) return value;

    values.push(value.value);
  }

  return runFn(source, declared, values, typeArgs, evaluateExpr);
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
  // A by-value receiver moves its name, as the borrow check found.
  if (movedReads.has(expr)) {
    const binding = lookup(scope, receiver);
    if (binding?.owner !== undefined) binding.owner.moved = true;
  }

  const plain = plainCallOnValue(expr, receiver, scope);
  if (plain !== undefined) return evaluateCall(source, plain, scope, evaluateExpr);

  return evaluateMethodCall(source, expr, receiver, scope, evaluateExpr);
}

/** The most calls that may nest, through each other or through function values, before the run is stopped. */
export const MAX_CALL_DEPTH = 200;

/**
 * Runs a fn's body with its arguments already evaluated, in a scope inside the one the fn was declared in. Each argument
 * is annotated with its parameter type under typeArgs. The result is labelled and annotated as a call gives it.
 */
export function runFn(
  source: string,
  def: FunctionDef,
  args: readonly Value[],
  typeArgs: Bindings,
  evaluateExpr: EvaluateExpr,
  ownsArguments = true,
): Result<Value, InterpretTuffError> {
  const budget = def.scope.budget;
  if (budget.depth >= MAX_CALL_DEPTH) return err(tooDeepCalls(source, MAX_CALL_DEPTH));

  const bindings = new Map<string, Binding>();
  const owned: Binding[] = [];
  for (const [index, param] of def.params.entries()) {
    const value = args[index];
    if (value === undefined) continue;

    const type = substitute(param.type, typeArgs);
    const given = annotateArgument(source, type, value);
    if (!given.ok) return given;

    const owner = ownsArguments ? dropOwnerOf(def.scope, given.value) : undefined;
    const binding: Binding = { mutable: false, cell: toCell(given.value, kindOfType(type)), owner };
    bindings.set(param.name, binding);
    if (owner !== undefined) owned.push(binding);
  }

  budget.depth += 1;
  const body = evaluateExpr(source, def.body, { ...childScope(def.scope), bindings, typeArgs, fnScope: true });
  budget.depth -= 1;
  if (!body.ok) return body;

  // A parameter that owns its struct value drops it when the body ends, last first, unless the body moved it out.
  for (const binding of owned.reverse()) {
    const dropped = invokeDrop(source, binding, evaluateExpr);
    if (!dropped.ok) return dropped;
  }

  // A fn without a return type has the type of its body, which is not checked against a declared type at run time.
  if (def.returnType.kind === TypeKind.Inferred) return ok(body.value);

  const result = def.thisResult === true ? labelResult(body.value, def.returnType) : body.value;
  return annotate(source, substitute(def.returnType, typeArgs), result);
}

/** Runs the drop of the struct value that a name owns, unless a move has taken the value out of the name. */
export function invokeDrop(source: string, binding: Binding, evaluateExpr: EvaluateExpr): Result<Value | undefined, InterpretTuffError> {
  const owner = binding.owner;
  if (owner === undefined || owner.moved) return ok(undefined);

  owner.moved = true;
  return runFn(source, owner.drop, [valueOf(binding.cell)], owner.drop.scope.typeArgs, evaluateExpr, false);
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
