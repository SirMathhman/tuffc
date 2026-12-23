// Drops in compiled code. Each binding holds the owner record the interpreter gives it, moves are marked at the reads that
// move, and the drop points that last use fixes are emitted into the code. A drop's body runs through the interpreter, on the
// cells the compiled code holds, so what the comparison checks is when each drop runs.
import { ok, type Result } from "../../core/diagnostics/result.ts";
import type { InterpretTuffError } from "../../core/diagnostics/diagnostic.ts";
import type { DropReplaced } from "../../core/semantics/arrays/evaluate-array.ts";
import { runFn } from "../../core/semantics/calls/evaluate-call.ts";
import { dropCell, dropOwnerOf, invokeDrop } from "../../core/semantics/drop/owner.ts";
import { evaluate } from "../../core/semantics/evaluate.ts";
import { declareFunction, toCell, type Binding, type DropOwner, type FunctionDef, type Scope } from "../../core/semantics/scope.ts";
import { ValueKind } from "../../core/semantics/types/kinds.ts";
import { isElements, type Value } from "../../core/semantics/types/operate.ts";
import { emitOperation, type Declaring, type DropDecl, type Emitter } from "../emitter.ts";
import type { Names, Variable } from "../names.ts";

/** A program that declares no drop replaces and leaves no value that has one to run. */
const dropNothing: DropReplaced = () => ok(undefined);

/** The bindings of variables, with the cells and owners their slots hold now. */
export function bindingsOf(emitter: Emitter, variables: Iterable<readonly [string, Variable]>): Map<string, Binding> {
  const bindings = new Map<string, Binding>();
  for (const [name, { slot, mutable, out, hidden }] of variables) {
    const cell = emitter.slots[slot];
    if (cell !== undefined) bindings.set(name, { mutable, cell, out, hidden, owner: emitter.owners[slot] });
  }

  return bindings;
}

/**
 * The definitions of the fns declared, and of the drops, each in a scope of what was visible where it was declared, so a call
 * in one of them reaches the fn it reaches in the interpreter. memo builds each fn once.
 */
export function visibleFunctions(
  emitter: Emitter,
  declared: ReadonlyMap<string, Declaring>,
  drops: readonly DropDecl[],
  memo = new Map<Declaring, FunctionDef>(),
): Map<string, FunctionDef> {
  const functions = new Map<string, FunctionDef>();
  for (const [name, fn] of declared) functions.set(name, definitionOf(emitter, fn, memo));

  const added = new Map<string, FunctionDef>();
  for (const { stmt, variables, functions: before } of drops) {
    const declaring: Scope = { ...emitter.scope, functions: new Map([...visibleFunctions(emitter, before, [], memo), ...added]), bindings: bindingsOf(emitter, variables) };
    // The drop is found by the key of its struct, and its plain name stays with the fns declared.
    for (const [name, definition] of declareFunction(stmt, declaring).functions) {
      if (name !== stmt.name && declaring.functions.get(name) !== definition) added.set(name, definition);
    }
  }

  return new Map([...functions, ...added]);
}

function definitionOf(emitter: Emitter, fn: Declaring, memo: Map<Declaring, FunctionDef>): FunctionDef {
  const held = memo.get(fn);
  if (held !== undefined) return held;

  const { declared, names } = fn;
  const scope: Scope = { ...emitter.scope, functions: visibleFunctions(emitter, names?.functions ?? new Map(), names?.drops ?? [], memo), bindings: bindingsOf(emitter, names?.variables ?? []) };
  const definition = { typeParams: declared.typeParams, params: declared.params, returnType: declared.returnType, body: declared.body, scope };
  memo.set(fn, definition);
  return definition;
}

/** The fns a drop body and the drop lookup see where names are in force. */
export function dropFunctions(emitter: Emitter, names: Names): ReadonlyMap<string, FunctionDef> {
  return visibleFunctions(emitter, names.functions, [...emitter.callerDrops, ...(names.drops ?? [])]);
}

/** The scope a binding owns its value in, which is where the drop of the value is looked up and run. */
export function ownerScope(emitter: Emitter, names: Names): Scope {
  return { ...emitter.scope, typeArgs: emitter.typeArgs, functions: dropFunctions(emitter, names), bindings: bindingsOf(emitter, names.variables) };
}

/** The owner of a value a name takes. Only a struct or an array has one, so no scope is built for any other value. */
export function ownerOf(emitter: Emitter, names: Names, value: Value): DropOwner | undefined {
  return isElements(value) ? dropOwnerOf(ownerScope(emitter, names), value) : undefined;
}

/** The drop of a value that is replaced or left behind. */
export function dropsReplaced(emitter: Emitter, names: Names): DropReplaced {
  if (!emitter.hasDrops) return dropNothing;

  const { source } = emitter;
  return (cell) => dropCell(source, cell, ownerScope(emitter, names), { evaluateExpr: evaluate, run: runFn });
}

const dropped = (ran: Result<undefined, InterpretTuffError>): Result<Value, InterpretTuffError> => (ran.ok ? ok({ kind: ValueKind.Void, value: 0n }) : ran);

/** Emits the drop of what each let owns and of each argument taken, the last first. */
export function emitDrops(emitter: Emitter, names: Names, items: readonly (number | string)[]): void {
  if (!emitter.hasDrops) return;

  for (const item of [...items].reverse()) {
    if (typeof item === "number") emitOwnedDrop(emitter, item);
    else {
      const drop = dropsReplaced(emitter, names);
      emitOperation(emitter, (value: Value) => dropped(drop(toCell(value))), item);
    }
  }
}

function emitOwnedDrop(emitter: Emitter, slot: number): void {
  const { source } = emitter;
  emitOperation(emitter, () => {
    const cell = emitter.slots[slot];
    const owner = emitter.owners[slot];
    return cell === undefined || owner === undefined ? ok({ kind: ValueKind.Void, value: 0n }) : dropped(invokeDrop(source, { mutable: false, cell, owner }, evaluate, runFn));
  });
}

/** Marks the value that the name in slot owns as moved, so the name no longer drops it. */
export function markMoved(emitter: Emitter, slot: number): void {
  const owner = emitter.owners[slot];
  if (owner !== undefined) owner.moved = true;
}
