import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { ValueKind } from "./operate.ts";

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
export interface MutableCell {
  kind: ValueKind;
  value: bigint;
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

/** Bindings visible at one nesting level, plus the scope they are nested in. */
// eslint-disable-next-line functional/type-declaration-immutability -- the bindings map is copied on each let and never mutated in place
export interface Scope {
  readonly parent: Scope | undefined;
  readonly bindings: ReadonlyMap<string, Binding>;
  readonly budget: StepBudget;
}

export function rootScope(): Scope {
  return {
    parent: undefined,
    bindings: new Map(),
    budget: { remaining: MAX_PROGRAM_STEPS },
  };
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
