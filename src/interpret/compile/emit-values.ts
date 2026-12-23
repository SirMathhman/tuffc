// Emits closures and fns used as values. The runtime library builds the value, so it has the kind and converts its arguments
// as in the interpreter. Each value keeps the slots from where it was made, and its calls run with them.
import { ok } from "../../diagnostics/result.ts";
import type { EvaluateExpr } from "../semantics/arrays/evaluate-array.ts";
import { fnValueOf, lambdaValue } from "../semantics/fn-values/fn-value.ts";
import type { FunctionDef, Scope } from "../semantics/scope.ts";
import { ValueKind } from "../semantics/types/kinds.ts";
import type { LambdaExpr } from "../syntax/ast.ts";
import { callOfFn } from "./emit-call.ts";
import { emitLibrary, viewOf } from "./emit-library.ts";
import { emitLibraryCall, withSlots, type Emitter } from "./emitter.ts";
import type { CompiledFn, EmitExpression, Names, Variable } from "./names.ts";

/** The scope a value reads names in: the visible variables and fns, from which the library takes the mode of the value. */
function valueScope(view: Scope, names: Names): Scope {
  const functions = new Map<string, FunctionDef>();
  const scope = { ...view, functions };
  for (const [name, { declared }] of names.functions) functions.set(name, { typeParams: [], params: declared.params, returnType: declared.returnType, body: declared.body, scope });

  return scope;
}

export function emitLambda(emitter: Emitter, names: Names, expr: LambdaExpr, expression: EmitExpression): string | undefined {
  emitter.reentrant = true;
  const params = new Map(expr.params.map((param): [string, Variable] => [param.name, { slot: emitter.slots.push(undefined) - 1, mutable: false }]));
  const run = (evaluate: EvaluateExpr, scope: Scope) => ok(lambdaValue(expr, valueScope(scope, names), evaluate));
  // A yield cannot leave the closure, so no block outside it is a target.
  const inner = { ...names, yieldsTo: undefined };

  return emitLibrary(emitter, inner, { parts: [expr.body], binds: new Map([[expr.body, params]]), reads: [...names.variables.keys()], captures: true, run }, expression);
}

/** Emits the value of a declared fn. Its calls run the compiled fn, which the emitted code passes to the library. */
export function emitFnValue(emitter: Emitter, names: Names, name: string, fn: CompiledFn): string {
  emitter.reentrant = true;
  const view = viewOf(emitter, names, [...names.variables.keys()]);
  return emitLibraryCall(
    emitter,
    (body) => {
      const captured = emitter.slots.slice();
      // The fn keeps the type arguments of the call that made the value.
      const { typeArgs } = emitter;
      const call = callOfFn(emitter, fn, () => typeArgs);
      const scope = valueScope(view(), names);
      const declared = scope.functions.get(name);
      if (body === undefined || declared === undefined) return ok({ kind: ValueKind.Void, value: 0n });

      const { kind } = fnValueOf(declared, () => ok({ kind: ValueKind.Void, value: 0n }), scope);
      return ok({ kind, call: (_, args) => withSlots(emitter, captured, () => call(body, ...args)) });
    },
    [fn.name],
  );
}

