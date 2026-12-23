// Emits the JavaScript of a call of a declared fn, which runs as the interpreter runs a call: one step, the arguments in order,
// a bounded depth, and each argument and result converted to its declared type.
import { err, ok } from "../../diagnostics/result.ts";
import { RETURNING } from "../semantics/types/returning.ts";
import { arityMismatch, tooDeepCalls, unknownFunction } from "../semantics/calls/call-errors.ts";
import { MAX_CALL_DEPTH } from "../semantics/calls/evaluate-call.ts";
import { annotateArgument, toCell } from "../semantics/scope.ts";
import { annotate, kindOfType } from "../semantics/types/type-test.ts";
import { plainCall } from "../semantics/calls/receiver-call.ts";
import { typeArgsOf } from "../semantics/calls/infer-type-args.ts";
import { bindTypes, substitute, type Bindings } from "../syntax/types/instantiate.ts";
import { TypeKind, type CallExpr } from "../syntax/ast.ts";
import { emitCallOf, emitOperation, emitStep, withSlots, type Call, type Emitter } from "./emitter.ts";
import { FILES } from "../../diagnostics/diagnostic.ts";
import { isFnCell } from "../semantics/scope.ts";
import type { Value } from "../semantics/types/operate.ts";
import type { EmitExpression, CompiledFn, Names } from "./names.ts";

export function emitCall(emitter: Emitter, names: Names, expr: CallExpr, expression: EmitExpression): string | undefined {
  if (expr.local === true) return undefined;
  if (expr.receiver !== undefined) return emitReceiverCall(emitter, names, expr, expr.receiver, expression);

  const fn = names.functions.get(expr.name);
  if (fn === undefined) return expr.typeArgs.length === 0 ? emitValueCall(emitter, names, expr, expression) : undefined;
  if (expr.args.length !== fn.declared.params.length) return undefined;

  emitStep(emitter);
  const inputs = emitArguments(emitter, names, expr, expression);

  return inputs === undefined ? undefined : emitCallOf(emitter, callOfFn(emitter, fn, (outer) => bindTypes(fn.declared.typeParams, typeArgsOf(expr).map((type) => substitute(type, outer)))), fn.name, inputs);
}

/**
 * Emits NAME.f(...) as the plain call f(&NAME, ...) or f(NAME, ...). A struct with methods of its own is not compiled, so a
 * receiver call that compiles is always the call of a declared fn.
 */
function emitReceiverCall(emitter: Emitter, names: Names, expr: CallExpr, receiver: string, expression: EmitExpression): string | undefined {
  const first = names.functions.get(expr.name)?.declared.params[0];
  if (first === undefined || !names.variables.has(receiver)) return undefined;

  return emitCall(emitter, names, plainCall(expr, receiver, first.type), expression);
}

function emitArguments(emitter: Emitter, names: Names, expr: CallExpr, expression: EmitExpression): readonly string[] | undefined {
  const inputs: string[] = [];
  for (const argument of expr.args) {
    const value = expression(emitter, names, argument);
    if (value === undefined) return undefined;

    inputs.push(value);
  }

  return inputs;
}

/** Emits a call of a name that holds a fn value. */
function emitValueCall(emitter: Emitter, names: Names, expr: CallExpr, expression: EmitExpression): string | undefined {
  const variable = names.variables.get(expr.name);
  if (variable === undefined) return undefined;

  const { source } = emitter;
  emitStep(emitter);
  const inputs = emitArguments(emitter, names, expr, expression);
  if (inputs === undefined) return undefined;

  return emitOperation(
    emitter,
    (...args: Value[]) => {
      const cell = emitter.slots[variable.slot];
      if (cell === undefined || !isFnCell(cell)) return err(unknownFunction(FILES.evaluate, source, expr.name));
      if (args.length !== cell.kind.params.length) return err(arityMismatch(FILES.evaluate, source, expr.name, cell.kind.params.length, args.length));

      return cell.call(source, args);
    },
    ...inputs,
  );
}

/** The run of one call of fn. bind gives the type arguments of the call from those in force where it is made. */
export function callOfFn(emitter: Emitter, fn: CompiledFn, bind: (outer: Bindings) => Bindings): Call {
  const { source, scope } = emitter;
  const { params, returnType } = fn.declared;
  const run: Call = (body, ...args) => {
    const outer = emitter.typeArgs;
    const bound = bind(outer);
    if (scope.budget.depth >= MAX_CALL_DEPTH) return err(tooDeepCalls(source, MAX_CALL_DEPTH));

    for (const [index, param] of params.entries()) {
      const value = args[index];
      const slot = fn.slots[index];
      if (value === undefined || slot === undefined) continue;

      const type = substitute(param.type, bound);
      const given = annotateArgument(source, type, value);
      if (!given.ok) return given;

      emitter.slots[slot] = toCell(given.value, kindOfType(type));
    }

    scope.budget.depth += 1;
    emitter.typeArgs = bound;
    const ran = body();
    emitter.typeArgs = outer;
    scope.budget.depth -= 1;
    // A return leaves the body as a signal, which this call takes, and its value waits in the emitter.
    const result = !ran.ok && ran.error === RETURNING && emitter.returned !== undefined ? ok(emitter.returned) : ran;

    // A fn without a return type has the type of its body, which is not checked against a declared type at run time.
    return !result.ok || returnType.kind === TypeKind.Inferred ? result : annotate(source, substitute(returnType, bound), result.value);
  };
  // With closures, a call can come back to a fn that is running, so the call puts back the slots it found.
  return (body, ...args) => (emitter.reentrant ? withSlots(emitter, [], () => run(body, ...args)) : run(body, ...args));
}
