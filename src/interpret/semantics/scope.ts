import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { Expr, FnParam, TypeExpr } from "../syntax/ast.ts";
import {
  aKind,
  isScalarKind,
  isTyped,
  sameKind,
  type ArrayKind,
  type StructKind,
  type Value,
  type ValueKind,
} from "./types/operate.ts";

/** How a binding is used. "value" holds its own number; "shared" and "mutable" are references. */
export enum ReferenceKind {
  Value = "value",
  Shared = "shared",
  Mutable = "mutable",
}

/**
 * The one mutable value in the evaluator. Assignment must update a binding
 * in place, and the binding is shared by every scope that can see it.
 */
export type MutableCell = ScalarCell | AggregateCell;

/** The storage of one number or boolean. */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface ScalarCell {
  kind: ValueKind;
  value: bigint;
}

/**
 * The storage of an array or struct: one cell per element or field, so each one can be
 * assigned on its own.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the element cells are updated in place by assignment
export interface AggregateCell {
  readonly kind: ArrayKind | StructKind;
  elements: MutableCell[];
}

export function isScalarCell(cell: MutableCell): cell is ScalarCell {
  return isScalarKind(cell.kind);
}

/** A new cell that holds a copy of value. */
export function toCell(value: Value): MutableCell {
  if (isTyped(value)) return { kind: value.kind, value: value.value };

  return { kind: value.kind, elements: value.elements.map(toCell) };
}

/** A copy of the value that a cell holds, so later changes to the cell do not change it. */
export function valueOf(cell: MutableCell): Value {
  if (isScalarCell(cell)) return { kind: cell.kind, value: cell.value };

  return { kind: cell.kind, elements: cell.elements.map(valueOf) };
}

/**
 * Stores value into cell in place, so every binding and reference that shares
 * the cell sees the new value. The caller has checked that the kinds match.
 */
export function storeInto(cell: MutableCell, value: Value): void {
  if (isScalarCell(cell) && isTyped(value)) {
    cell.value = value.value;
    return;
  }
  if (!isScalarCell(cell) && !isTyped(value)) {
    cell.elements.splice(0, cell.elements.length, ...value.elements.map(toCell));
  }
}

/** A named number. Only a mutable binding may be assigned after its let. */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface ValueBinding {
  readonly mutable: boolean;
  readonly cell: MutableCell;
  readonly reference: ReferenceKind.Value;
}

/**
 * A reference to target, which may itself be a reference. cell is the cell of
 * the number at the end of the chain, so reads and writes see later changes.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface ReferenceBinding {
  readonly mutable: boolean;
  readonly cell: MutableCell;
  readonly reference: ReferenceKind.Shared | ReferenceKind.Mutable;
  readonly target: Binding;
}

// eslint-disable-next-line functional/type-declaration-immutability -- the bindings hold shared cells that assignment updates in place
export type Binding = ValueBinding | ReferenceBinding;

/** The reference that a * marks dereference, and the binding it points to. */
// eslint-disable-next-line functional/type-declaration-immutability -- the places hold shared cells that assignment updates in place
export interface Resolved {
  readonly holder: ReferenceBinding;
  readonly place: Binding;
}

/** The most statements one program may run. Every scope of the program draws on the same budget. */
export const MAX_PROGRAM_STEPS = 1_000_000;

/** The statement runs left for one program. Running a statement uses one. */
// eslint-disable-next-line functional/type-declaration-immutability -- the budget is one counter that every scope of the program shares and that running a statement decrements
export interface StepBudget {
  remaining: number;
}

/** A declared fn: what a call needs to run its body. scope is the scope the fn was declared in. */
// eslint-disable-next-line functional/type-declaration-immutability -- the scope holds shared cells that assignment updates in place
export interface FunctionDef {
  readonly params: readonly FnParam[];
  readonly returnType: TypeExpr;
  readonly body: Expr;
  readonly scope: Scope;
}

/** Bindings and functions visible at one nesting level, plus the scope they are nested in. */
// eslint-disable-next-line functional/type-declaration-immutability -- the bindings map is copied on each let and never mutated in place
export interface Scope {
  readonly parent: Scope | undefined;
  readonly bindings: ReadonlyMap<string, Binding>;
  readonly functions: ReadonlyMap<string, FunctionDef>;
  readonly budget: StepBudget;
}

export function rootScope(): Scope {
  return {
    parent: undefined,
    bindings: new Map(),
    functions: new Map(),
    budget: { remaining: MAX_PROGRAM_STEPS },
  };
}

/** A new scope nested in parent, with no names of its own. It draws on the same step budget. */
export function childScope(parent: Scope): Scope {
  return { parent, bindings: new Map(), functions: new Map(), budget: parent.budget };
}

/** The nearest function of this name, looking outward from scope. */
export function lookupFunction(scope: Scope, name: string): FunctionDef | undefined {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    const declared = current.functions.get(name);
    if (declared !== undefined) return declared;

    current = current.parent;
  }

  return undefined;
}

/** Uses one statement run or call from the program's budget. Stops with a loop-limit diagnostic when none is left. */
export function spendStep(source: string, scope: Scope): InterpretTuffError | undefined {
  if (scope.budget.remaining === 0) {
    return interpretError(
      InterpretTuffReason.LoopLimit,
      FILES.evaluate,
      echoInput(source),
      `the program ran more than ${MAX_PROGRAM_STEPS} statements and calls in total, so it was stopped`,
      `reduce the nesting, the bounds of the loops, or the calls so the program runs fewer steps.`,
    );
  }

  scope.budget.remaining -= 1;
  return undefined;
}

export function lookup(scope: Scope, name: string): Binding | undefined {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) return binding;

    current = current.parent;
  }

  return undefined;
}

/** Builds an unknown-identifier error for a name that is not in scope. */
export function unknownName(file: string, source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.UnknownIdentifier,
    file,
    echoInput(source),
    `no binding named "${echoInput(name)}" is in scope`,
    `declare "${echoInput(name)}" with let before using it, such as let ${echoInput(name)} = 1;`,
  );
}

/**
 * The error when a value's type is not the type of the cell it would be stored
 * into, or undefined when they match. target names the place in the message.
 */
export function mismatchInto(
  file: string,
  source: string,
  target: string,
  cell: MutableCell,
  value: Value,
  fix: string,
): InterpretTuffError | undefined {
  if (sameKind(cell.kind, value.kind)) return undefined;

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    file,
    echoInput(source),
    `${target} holds ${aKind(cell.kind)}, but the new value is ${aKind(value.kind)}`,
    fix,
  );
}

/**
 * The lengths that differ between a cell and a value, at the top or at the same position
 * in a nested array, or undefined when every position has the same length. The first
 * difference found is returned as [length in the cell, length in the value].
 */
function firstLengthMismatch(cell: MutableCell, value: Value): readonly [number, number] | undefined {
  if (isScalarCell(cell) || isTyped(value)) return undefined;
  if (cell.elements.length !== value.elements.length) return [cell.elements.length, value.elements.length];

  for (const [index, element] of cell.elements.entries()) {
    const other = value.elements[index];
    const found = other === undefined ? undefined : firstLengthMismatch(element, other);
    if (found !== undefined) return found;
  }

  return undefined;
}

/**
 * The error for storing a value whose arrays have other lengths than the cell's, or undefined
 * when they match. The static check catches the cases where both lengths are known before
 * running; this one catches the rest, such as a value read through a reference.
 */
export function lengthMismatchInto(
  file: string,
  source: string,
  target: string,
  cell: MutableCell,
  value: Value,
  fix: string,
): InterpretTuffError | undefined {
  const found = firstLengthMismatch(cell, value);
  if (found === undefined) return undefined;

  const [have, got] = found;
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    file,
    echoInput(source),
    `${target} has ${have} elements where the new value has ${got}`,
    fix,
  );
}

/** The number of references a binding passes through before it reaches a value. */
export function referenceDepth(binding: Binding): number {
  if (binding.reference === ReferenceKind.Value) return 0;

  return 1 + referenceDepth(binding.target);
}

/** Builds a reference-misuse error for a reference used where a number or a plain name is needed. */
export function misuse(
  file: string,
  source: string,
  cause: string,
  fix: string,
): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ReferenceMisuse,
    file,
    echoInput(source),
    cause,
    fix,
  );
}

/**
 * Follows levels of * from a binding. Each level must pass through a
 * reference. The result is the last reference and the binding it points to.
 */
export function resolveDeref(
  source: string,
  name: string,
  binding: Binding,
  levels: number,
): Result<Resolved, InterpretTuffError> {
  if (binding.reference === ReferenceKind.Value) {
    return err(
      misuse(
        FILES.scope,
        source,
        `the * chain on "${echoInput(name)}" reaches a value that is not a reference, so it cannot be dereferenced`,
        `remove a * from the chain, or bind a reference with let ${echoInput(name)} = &x; first.`,
      ),
    );
  }
  if (levels === 1) return ok({ holder: binding, place: binding.target });

  return resolveDeref(source, name, binding.target, levels - 1);
}
