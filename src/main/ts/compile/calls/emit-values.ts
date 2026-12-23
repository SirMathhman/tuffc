// Emits closures and fns used as values. The runtime library builds the value, so it has the kind and converts its arguments
// as in the interpreter. Each value keeps the slots from where it was made, and its calls run with them.
import { err, ok, type Result } from "../../core/diagnostics/result.ts";
import type { InterpretTuffError } from "../../core/diagnostics/diagnostic.ts";
import { runFn } from "../../core/semantics/calls/evaluate-call.ts";
import { MAX_CALL_DEPTH } from "../../core/semantics/calls/evaluate-call.ts";
import { tooDeepCalls } from "../../core/semantics/calls/call-errors.ts";
import { annotateArgument, toCell } from "../../core/semantics/scope.ts";
import { parameterHolder } from "../../core/semantics/types/refinement/refinement.ts";
import { annotate, kindOfType } from "../../core/semantics/types/type-test.ts";
import { labelResult } from "../../core/semantics/types/this-result.ts";
import { substitute, type Bindings } from "../../core/syntax/types/instantiate.ts";
import { invokeDrop } from "../../core/semantics/drop/owner.ts";
import { ownerOf, visibleFunctions } from "../drops/emit-drops.ts";
import { evaluate } from "../../core/semantics/evaluate.ts";
import { RETURNING } from "../../core/semantics/types/returning.ts";
import type { EvaluateExpr } from "../../core/semantics/arrays/evaluate-array.ts";
import { fnValueOf, lambdaValue } from "../../core/semantics/fn-values/fn-value.ts";
import type { Scope } from "../../core/semantics/scope.ts";
import { ValueKind } from "../../core/semantics/types/kinds.ts";
import { type LambdaExpr, TypeKind } from "../../core/syntax/ast.ts";
import { emitLibrary, viewOf } from "../emit-library.ts";
import { emitLibraryCall, withSlots, type Call, type Emitter } from "../emitter.ts";
import type { CompiledFn, EmitExpression, Names, Variable } from "../names.ts";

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
      const given = annotateArgument(source, type, value, parameterHolder(param.name));
      if (!given.ok) return given;

      emitter.slots[slot] = toCell(given.value, kindOfType(type));
      // A method called by a later one takes its drops from the method that calls it.
      if (emitter.hasDrops && fn.names !== undefined && fn.member !== true) {
        const held = ownerOf(emitter, fn.names, given.value);
        // A fn named after drop ends the value it takes, so only what the value holds is left to drop.
        emitter.owners[slot] = held !== undefined && scope.budget.consumers.has(fn.declared.body) ? { ...held, shallow: true } : held;
      }
    }

    scope.budget.depth += 1;
    emitter.typeArgs = bound;
    const ran = body();
    emitter.typeArgs = outer;
    scope.budget.depth -= 1;
    // A return leaves the body as a signal, which this call takes, and its value waits in the emitter.
    const result = !ran.ok && ran.error === RETURNING && emitter.returned !== undefined ? ok(emitter.returned) : ran;

    // A fn without a return type has the type of its body, which is not checked against a declared type at run time.
    if (!result.ok) return result;

    const ended = dropParams(emitter, fn);
    if (!ended.ok) return ended;
    if (returnType.kind === TypeKind.Inferred) return result;

    const type = substitute(returnType, bound);
    return annotate(source, type, fn.declared.thisResult === true ? labelResult(result.value, type) : result.value);
  };
  // With closures, a call can come back to a fn that is running, so the call puts back the slots it found.
  return (body, ...args) => (emitter.reentrant ? withSlots(emitter, [], () => run(body, ...args)) : run(body, ...args));
}

/** A parameter that owns its value drops it when the body ends, last first, unless the body moved it out. */
function dropParams(emitter: Emitter, fn: CompiledFn): Result<undefined, InterpretTuffError> {
  const { source } = emitter;
  for (const slot of emitter.hasDrops ? [...fn.slots].reverse() : []) {
    const cell = emitter.slots[slot];
    const owner = emitter.owners[slot];
    if (cell === undefined || owner === undefined) continue;

    const ended = invokeDrop(source, { mutable: false, cell, owner }, evaluate, runFn);
    if (!ended.ok) return ended;
  }

  return ok(undefined);
}

/** The scope a value reads names in: the visible variables and fns, from which the library takes the mode of the value. */
function valueScope(emitter: Emitter, view: Scope, names: Names): Scope {
  return { ...view, functions: visibleFunctions(emitter, names.functions, []) };
}

export function emitLambda(emitter: Emitter, names: Names, expr: LambdaExpr, expression: EmitExpression): string | undefined {
  emitter.reentrant = true;
  const params = new Map(expr.params.map((param): [string, Variable] => [param.name, { slot: emitter.slots.push(undefined) - 1, mutable: false }]));
  const run = (evaluate: EvaluateExpr, scope: Scope) => ok(lambdaValue(expr, valueScope(emitter, scope, names), evaluate));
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
      const scope = valueScope(emitter, view(), names);
      const declared = scope.functions.get(name);
      if (body === undefined || declared === undefined) return ok({ kind: ValueKind.Void, value: 0n });

      const { kind } = fnValueOf(declared, () => ok({ kind: ValueKind.Void, value: 0n }), scope);
      return ok({ kind, call: (_, args) => withSlots(emitter, captured, () => call(body, ...args)) });
    },
    [fn.name],
  );
}
