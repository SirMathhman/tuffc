// Emits the JavaScript of a call of a declared fn, which runs as the interpreter runs a call: one step, the arguments in order,
// a bounded depth, and each argument and result converted to its declared type.
import { err, ok } from "../../../diagnostics/result.ts";
import { arityMismatch, unknownFunction } from "../../semantics/calls/call-errors.ts";
import { movedReads } from "../../semantics/types/move-reads.ts";
import { isStructKind, ValueKind } from "../../semantics/types/kinds.ts";
import { markMoved } from "../drops/emit-drops.ts";
import { plainCall } from "../../semantics/calls/receiver-call.ts";
import { callOfFn } from "./emit-values.ts";
import { emitMethodCall } from "./emit-methods.ts";
import { typeArgsOf } from "../../semantics/calls/infer-type-args.ts";
import { bindTypes, substitute } from "../../syntax/types/instantiate.ts";
import type { CallExpr } from "../../syntax/ast.ts";
import { emitCallOf, emitOperation, emitStep, freshName, type Emitter } from "../emitter.ts";
import { FILES } from "../../../diagnostics/diagnostic.ts";
import { isFnCell, valueOf, type MutableCell } from "../../semantics/scope.ts";
import { booleanValue, isElements, isRefValue, type Value } from "../../semantics/types/operate.ts";
import type { EmitExpression, Names } from "../names.ts";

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
 * Emits NAME.f(...): a method of the struct that NAME holds, or the plain call f(&NAME, ...) or f(NAME, ...) of a declared fn.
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
  if (first === undefined) return emitMethodCall(emitter, names, expr, receiver, expression);

  const plain = plainCall(expr, receiver, first.type);
  const held = names.variables.get(receiver);
  if (held === undefined) return undefined;
  if (!emitter.methodNames.has(expr.name)) return emitCall(emitter, names, plain, expression);

  return emitEither(emitter, names, expr, receiver, plain, held.slot, expression);
}

/** Emits a call that is a method of the struct the name holds when that struct has one, and else the plain call. */
function emitEither(emitter: Emitter, names: Names, expr: CallExpr, receiver: string, plain: CallExpr, slot: number, expression: EmitExpression): string | undefined {
  const test = emitOperation(emitter, () => ok(booleanValue(holdsMethod(emitter.slots[slot], expr.name))));
  const result = freshName(emitter, "v");
  emitter.lines.push(`let ${result};`, `if (${test}.value === 1n) {`);
  const method = emitMethodCall(emitter, names, expr, receiver, expression);
  if (method === undefined) return undefined;

  emitter.lines.push(`${result} = ${method};`, "} else {");
  const called = emitCall(emitter, names, plain, expression);
  if (called === undefined) return undefined;

  emitter.lines.push(`${result} = ${called};`, "}");
  return result;
}

/** Whether the cell holds, itself or through references, a struct with an out fn of this name. */
function holdsMethod(cell: MutableCell | undefined, name: string): boolean {
  let held = cell === undefined ? undefined : valueOf(cell);
  while (held !== undefined && isRefValue(held)) held = valueOf(held.target);

  return held !== undefined && isElements(held) && isStructKind(held.kind) && held.kind.struct.methods?.some((method) => method.name === name && method.private !== true) === true;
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
