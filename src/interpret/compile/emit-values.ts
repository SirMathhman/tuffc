// Emits closures and fns used as values. The runtime library builds the value, so it has the kind and converts its arguments
// as in the interpreter. Each value keeps the slots from where it was made, and its calls run with them.
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { evaluateMethodCall } from "../semantics/calls/method-call.ts";
import { runFn } from "../semantics/calls/evaluate-call.ts";
import { MAX_CALL_DEPTH } from "../semantics/calls/evaluate-call.ts";
import { tooDeepCalls } from "../semantics/calls/call-errors.ts";
import { annotateArgument, toCell } from "../semantics/scope.ts";
import { annotate, kindOfType } from "../semantics/types/type-test.ts";
import { labelResult } from "../semantics/types/this-result.ts";
import { substitute, type Bindings } from "../syntax/types/instantiate.ts";
import { dropOwnerOf, invokeDrop } from "../semantics/drop/owner.ts";
import { bindingsOf, dropsReplaced, ownerScope } from "./drops/emit-drops.ts";
import { evaluate } from "../semantics/evaluate.ts";
import { thisValue } from "../semantics/this-scope.ts";
import { resolveStruct } from "../semantics/types/this-result.ts";
import { RETURNING } from "../semantics/types/returning.ts";
import { lookup } from "../semantics/scope.ts";
import type { Value } from "../semantics/types/operate.ts";
import type { EvaluateExpr } from "../semantics/arrays/evaluate-array.ts";
import { fnValueOf, lambdaValue } from "../semantics/fn-values/fn-value.ts";
import type { FunctionDef, Scope } from "../semantics/scope.ts";
import { ValueKind } from "../semantics/types/kinds.ts";
import { ExprKind, StatementKind, type CallExpr, type LambdaExpr, type StructType, type FnStatement, TypeKind, type Expr } from "../syntax/ast.ts";
import { emitLibrary, viewOf } from "./emit-library.ts";
import { emitLibraryCall, emitReturn, freshName, withSlots, type Call, type CompiledMethod, type Emitter } from "./emitter.ts";
import type { CompiledFn, EmitExpression, Names, Variable } from "./names.ts";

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
      if (emitter.hasDrops && fn.names !== undefined) {
        const held = dropOwnerOf(ownerScope(emitter, fn.names), given.value);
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


/** A bare this: the library builds its struct from the names that the fn being written declares, or the program outside any fn. */
export function emitThis(emitter: Emitter, names: Names, outOnly: boolean): string {
  const { source } = emitter;
  const locals = [...names.variables].filter(([name, variable]) => names.outer?.get(name) !== variable);

  return emitLibraryCall(
    emitter,
    () => {
      const bindings = bindingsOf(emitter, locals);
      return thisValue(source, { ...emitter.scope, bindings, fnScope: true }, outOnly);
    },
    [],
  );
}

/**
 * Emits the body of each method of the struct that a fn returns. A body sees the fields, the methods before it, and its
 * params. The run records each body, which a method call finds by its node.
 */
export function emitMethods(emitter: Emitter, struct: StructType, expression: EmitExpression): boolean {
  const resolved = resolveStruct(struct);
  const functions = new Map<string, CompiledFn>();
  const slot = (): number => emitter.slots.push(undefined) - 1;
  // The methods of one struct share the slots of its fields, so a method that calls an earlier one gives it the fields.
  const fields = resolved.fields.map((field): [string, Variable] => [field.name, { slot: slot(), mutable: field.mutable }]);
  for (const method of resolved.methods ?? []) {
    const slots = method.params.map(slot);
    const binds = new Map<string, Variable>(fields);
    if (method.receiver !== undefined) binds.set(method.receiver.name, { slot: slot(), mutable: false });
    for (const [index, param] of method.params.entries()) binds.set(param.name, { slot: slots[index] ?? 0, mutable: false });

    // A method that returns a struct of its own has the methods of that struct to compile first.
    if (method.thisResult === true && method.returnType.kind === TypeKind.Struct && !emitMethods(emitter, method.returnType, expression)) return false;

    const name = freshName(emitter, "m");
    emitter.lines.push(`const ${name} = () => {`);
    const value = expression(emitter, { variables: binds, functions: new Map(functions), outer: new Map(fields) }, method.body);
    if (value === undefined) return false;

    emitReturn(emitter, (given: Value) => ok(given), value);
    emitter.lines.push("};");
    emitLibraryCall(
      emitter,
      (body) => {
        if (body !== undefined) emitter.methods.set(method.body, { run: body, binds });

        return ok({ kind: ValueKind.Void, value: 0n });
      },
      [name],
    );
    const declared: FnStatement = { kind: StatementKind.Fn, name: method.name, typeParams: [], params: method.params, returnType: method.returnType, body: method.body, thisResult: method.thisResult };
    functions.set(method.name, { name, slots, declared, member: true });
  }

  return true;
}

/** Emits NAME.f(...) as a method of the struct that NAME holds: the library runs it, with each argument a part. */
export function emitMethodCall(emitter: Emitter, names: Names, expr: CallExpr, receiver: string, expression: EmitExpression): string | undefined {
  const { source } = emitter;
  if (!names.variables.has(receiver)) return undefined;

  const run = (evaluatePart: EvaluateExpr, scope: Scope) => {
    const outer = emitter.callerDrops;
    emitter.callerDrops = names.drops ?? [];
    const ran = evaluateMethodCall(source, expr, receiver, scope, methodEvaluator(emitter, names, expr.args, evaluatePart), runFn, dropsReplaced(emitter, names));
    emitter.callerDrops = outer;
    return ran;
  };

  return emitLibrary(emitter, names, { parts: expr.args, reads: [receiver], run }, expression);
}

/**
 * The evaluator the library runs method calls with: parts are the expressions compiled for the construct, and each method
 * body runs compiled. Any other node is one the library made, such as a receiver, which the interpreter's evaluator reads.
 */
export function methodEvaluator(emitter: Emitter, names: Names, parts: readonly Expr[], evaluatePart: EvaluateExpr): EvaluateExpr {
  const taken: EvaluateExpr = (text, part, scope) => {
    const method = emitter.methods.get(part);
    if (method !== undefined) return runMethod(emitter, method, scope);
    if (part.kind === ExprKind.Call && part.receiver !== undefined) return evaluateMethodCall(text, part, part.receiver, scope, taken, runFn, dropsReplaced(emitter, names));

    return parts.includes(part) ? evaluatePart(text, part, scope) : evaluate(text, part, scope);
  };
  return taken;
}

/** Runs the body of a method, with the fields and params of the call in their slots. */
function runMethod(emitter: Emitter, method: CompiledMethod, scope: Scope): Result<Value, InterpretTuffError> {
  return withSlots(emitter, [], () => {
    for (const [name, { slot }] of method.binds) {
      emitter.slots[slot] = lookup(scope, name)?.cell;
      emitter.owners[slot] = lookup(scope, name)?.owner;
    }

    const outer = emitter.typeArgs;
    emitter.typeArgs = scope.typeArgs;
    const ran = method.run();
    emitter.typeArgs = outer;
    if (!ran.ok && ran.error === RETURNING && scope.returns !== undefined) scope.returns.value = emitter.returned;

    return ran;
  });
}
