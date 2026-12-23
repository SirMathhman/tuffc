// Emits bare this, the methods of the struct a fn returns, and calls of them. The runtime library builds the struct and runs
// a method call, and each method body runs compiled.
import { ok, type Result } from "../../core/diagnostics/result.ts";
import type { InterpretTuffError } from "../../core/diagnostics/diagnostic.ts";
import { evaluateMethodCall } from "../../core/semantics/calls/method-call.ts";
import { runFn } from "../../core/semantics/calls/evaluate-call.ts";
import { bindingsOf, dropsReplaced } from "../drops/emit-drops.ts";
import { evaluate } from "../../core/semantics/evaluate.ts";
import { thisValue } from "../../core/semantics/this-scope.ts";
import { resolveStruct } from "../../core/semantics/types/this-result.ts";
import { RETURNING } from "../../core/semantics/types/returning.ts";
import { lookup } from "../../core/semantics/scope.ts";
import type { Value } from "../../core/semantics/types/operate.ts";
import type { EvaluateExpr } from "../../core/semantics/arrays/evaluate-array.ts";
import type { Scope } from "../../core/semantics/scope.ts";
import { ValueKind } from "../../core/semantics/types/kinds.ts";
import { ExprKind, StatementKind, type CallExpr, type StructType, type FnStatement, TypeKind, type Expr } from "../../core/syntax/ast.ts";
import { emitBuilt, emitLibrary } from "../emit-library.ts";
import { emitLibraryCall, emitReturn, freshName, withSlots, type Call, type CompiledMethod, type Emitter } from "../emitter.ts";
import type { CompiledFn, EmitExpression, Names, Variable } from "../names.ts";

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
    // A method sees the fields and the methods before it.
    functions.set(method.name, { name, slots, declared, member: true, names: { variables: new Map(fields), functions: new Map(functions) } });
  }

  return true;
}

/** Emits NAME.f(...) as a method of the struct that NAME holds: the library runs it, with each argument a part. */
export function emitMethodCall(emitter: Emitter, names: Names, expr: CallExpr, receiver: string, expression: EmitExpression, functions?: readonly string[]): string | undefined {
  const { source } = emitter;
  if (!names.variables.has(receiver)) return undefined;

  const run = (evaluatePart: EvaluateExpr, scope: Scope) => {
    const outer = emitter.callerDrops;
    emitter.callerDrops = names.drops ?? [];
    const ran = evaluateMethodCall(source, expr, receiver, scope, methodEvaluator(emitter, names, expr.args, evaluatePart), runFn, dropsReplaced(emitter, names));
    emitter.callerDrops = outer;
    return ran;
  };

  const construct = { parts: expr.args, reads: [receiver], run };
  return functions === undefined ? emitLibrary(emitter, names, construct, expression) : emitBuilt(emitter, names, construct, functions);
}

/**
 * The evaluator the library runs method calls with: parts are the expressions compiled for the construct, and each method
 * body runs compiled.
 */
export function methodEvaluator(emitter: Emitter, names: Names, parts: readonly Expr[], evaluatePart: EvaluateExpr): EvaluateExpr {
  const taken: EvaluateExpr = (text, part, scope) => {
    const method = emitter.methods.get(part);
    if (method !== undefined) return runMethod(emitter, method, scope);
    if (part.kind === ExprKind.Call && part.receiver !== undefined) return evaluateMethodCall(text, part, part.receiver, scope, taken, runFn, dropsReplaced(emitter, names));

    // A receiver is a name or a reference the library made. Any other node is for the construct, which runs its parts and the
    // drop bodies, and reports a node that is neither.
    const receiver = !parts.includes(part) && (part.kind === ExprKind.Identifier || part.kind === ExprKind.Ref);
    return receiver ? evaluate(text, part, scope) : evaluatePart(text, part, scope);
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
