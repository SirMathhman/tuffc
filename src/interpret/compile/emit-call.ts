// Emits the JavaScript of a call of a declared fn, which runs as the interpreter runs a call: one step, the arguments in order,
// a bounded depth, and each argument and result converted to its declared type.
import { err, ok } from "../../diagnostics/result.ts";
import { arityMismatch, unknownFunction } from "../semantics/calls/call-errors.ts";
import { movedReads } from "../semantics/types/move-reads.ts";
import { ValueKind } from "../semantics/types/kinds.ts";
import { markMoved } from "./drops/emit-drops.ts";
import { plainCall } from "../semantics/calls/receiver-call.ts";
import { callOfFn, emitMethodCall } from "./emit-values.ts";
import { typeArgsOf } from "../semantics/calls/infer-type-args.ts";
import { bindTypes, substitute } from "../syntax/types/instantiate.ts";
import type { CallExpr } from "../syntax/ast.ts";
import { emitCallOf, emitOperation, emitStep, type Emitter } from "./emitter.ts";
import { FILES } from "../../diagnostics/diagnostic.ts";
import { isFnCell } from "../semantics/scope.ts";
import type { Value } from "../semantics/types/operate.ts";
import type { EmitExpression, Names } from "./names.ts";

export function emitCall(emitter: Emitter, names: Names, expr: CallExpr, expression: EmitExpression): string | undefined {
  if (expr.receiver !== undefined) return emitReceiverCall(emitter, names, expr, expr.receiver, expression);

  const declared = names.functions.get(expr.name);
  // A method value takes its drops from where it is called, which is after them.
  const fn = declared?.declared.methodValue === true ? { ...declared, names } : declared;
  if (fn === undefined) return expr.typeArgs.length === 0 ? emitValueCall(emitter, names, expr, expression) : undefined;
  if (expr.args.length !== fn.declared.params.length) return undefined;

  emitStep(emitter);
  const inputs = emitArguments(emitter, names, expr, expression);

  return inputs === undefined ? undefined : emitCallOf(emitter, callOfFn(emitter, fn, (outer) => (fn.member === true ? outer : bindTypes(fn.declared.typeParams, typeArgsOf(expr).map((type) => substitute(type, outer))))), fn.name, inputs);
}

/**
 * Emits NAME.f(...) as the plain call f(&NAME, ...) or f(NAME, ...). A struct with methods of its own is not compiled, so a
 * receiver call that compiles is always the call of a declared fn.
 */
function emitReceiverCall(emitter: Emitter, names: Names, expr: CallExpr, receiver: string, expression: EmitExpression): string | undefined {
  // A receiver taken by value moves out of its name, as the borrow check found.
  const taken = names.variables.get(receiver);
  if (emitter.hasDrops && taken !== undefined && (movedReads.has(expr) || expr.takesReceiver === true)) {
    emitOperation(emitter, () => {
      markMoved(emitter, taken.slot);
      return ok({ kind: ValueKind.Void, value: 0n });
    });
  }

  const first = names.functions.get(expr.name)?.declared.params[0];
  // Which of the two a call runs depends on the struct the name holds, so a name that both could be is not compiled.
  if (emitter.methodNames.has(expr.name)) return first === undefined ? emitMethodCall(emitter, names, expr, receiver, expression) : undefined;
  if (first === undefined || !names.variables.has(receiver)) return undefined;

  return emitCall(emitter, names, plainCall(expr, receiver, first.type), expression);
}

function emitArguments(emitter: Emitter, names: Names, expr: CallExpr, expression: EmitExpression): readonly string[] | undefined {
  const inputs: string[] = [];
  for (const argument of expr.args) {
    // A return out of this argument drops the ones already taken.
    const within = emitter.hasDrops ? { ...names, pending: [...(names.pending ?? []), ...inputs] } : names;
    const value = expression(emitter, within, argument);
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
