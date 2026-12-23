// Emits the JavaScript of a call of a declared fn, which runs as the interpreter runs a call: one step, the arguments in order,
// a bounded depth, and each argument and result converted to its declared type.
import { err, ok } from "../../diagnostics/result.ts";
import { RETURNING } from "../semantics/types/returning.ts";
import { tooDeepCalls } from "../semantics/calls/call-errors.ts";
import { MAX_CALL_DEPTH } from "../semantics/calls/evaluate-call.ts";
import { annotateArgument, toCell } from "../semantics/scope.ts";
import { annotate, kindOfType } from "../semantics/types/type-test.ts";
import { TypeKind, type CallExpr } from "../syntax/ast.ts";
import { emitCallOf, emitStep, type Call, type Emitter } from "./emitter.ts";
import type { EmitExpression, CompiledFn, Names } from "./names.ts";

export function emitCall(emitter: Emitter, names: Names, expr: CallExpr, expression: EmitExpression): string | undefined {
  const fn = names.functions.get(expr.name);
  const direct = expr.receiver === undefined && expr.local !== true && expr.typeArgs.length === 0;
  if (fn === undefined || !direct || expr.args.length !== fn.declared.params.length) return undefined;

  const { source, scope } = emitter;
  emitStep(emitter);

  const inputs: string[] = [];
  for (const argument of expr.args) {
    const value = expression(emitter, names, argument);
    if (value === undefined) return undefined;

    inputs.push(value);
  }

  return emitCallOf(emitter, callOfFn(emitter, fn), fn.name, inputs);
}

/** The run of one call of fn. */
function callOfFn(emitter: Emitter, fn: CompiledFn): Call {
  const { source, scope } = emitter;
  const { params, returnType } = fn.declared;
  return (body, ...args) => {
    if (scope.budget.depth >= MAX_CALL_DEPTH) return err(tooDeepCalls(source, MAX_CALL_DEPTH));

    for (const [index, param] of params.entries()) {
      const value = args[index];
      const slot = fn.slots[index];
      if (value === undefined || slot === undefined) continue;

      const given = annotateArgument(source, param.type, value);
      if (!given.ok) return given;

      emitter.slots[slot] = toCell(given.value, kindOfType(param.type));
    }

    scope.budget.depth += 1;
    const ran = body();
    scope.budget.depth -= 1;
    // A return leaves the body as a signal, which this call takes, and its value waits in the emitter.
    const result = !ran.ok && ran.error === RETURNING && emitter.returned !== undefined ? ok(emitter.returned) : ran;

    // A fn without a return type has the type of its body, which is not checked against a declared type at run time.
    return !result.ok || returnType.kind === TypeKind.Inferred ? result : annotate(source, returnType, result.value);
  };
}
