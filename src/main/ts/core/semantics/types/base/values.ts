// The values that evaluate produces and the cells that hold them, with the guards that tell them apart.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import type { Result } from "../../../diagnostics/result.ts";
import { type ArrayKind, type FnKind, type Kind, type RefKind, type StructKind, type UnionKind, ValueKind, isScalarKind } from "./kinds.ts";

/** A number or boolean and its value, as returned by evaluate. */
export interface Typed {
  readonly kind: ValueKind;
  readonly value: bigint;
}

/** An array and its elements, in order. Each element is a Value of the element type. */
export interface ArrayValue {
  readonly kind: ArrayKind;
  readonly elements: readonly Value[];
}

/** A struct and its fields, in the order they are declared. */
export interface StructValue {
  readonly kind: StructKind;
  readonly elements: readonly Value[];
  /** The JS value of an extern type, which only a host reads. */
  readonly host?: unknown;
}

/** The storage of one number or boolean. */
export interface ScalarCell {
  kind: ValueKind;
  value: bigint;
  /** The union a name was declared with, such as U8 | Bool. Absent when the name has one type; kind then is the value's type. */
  readonly union?: UnionKind;
}

/**
 * The storage of an array or struct: one cell per element or field, so each one can be
 * assigned on its own.
 */
export interface AggregateCell {
  /** Changes only in the owned type it is, when a value of a more specific one is stored. */
  kind: ArrayKind | StructKind;
  elements: MutableCell[];
  /** The JS value of an extern type, which only a host reads. */
  readonly host?: unknown;
  /** Set for a part that a move has taken out of its array or struct, which then no longer drops it. */
  gone?: boolean;
  /** The owned types of the place the cell is, which a value stored in it takes. */
  readonly slot?: readonly string[];
}

/** The storage of a reference: the cell it points to, which assignment can change. */
export interface RefCell {
  readonly kind: RefKind;
  target: MutableCell;
}

/**
 * The one mutable value in the evaluator. Assignment must update a binding
 * in place, and the binding is shared by every scope and reference that can see it.
 */
export type MutableCell = ScalarCell | AggregateCell | RefCell | FnCell;

/** The call that runs a function value with its arguments, which are already evaluated. */
export type FnCall = (source: string, args: readonly Value[]) => Result<Value, InterpretTuffError>;

/** The storage of a function value: its type, and the call that runs it. A cell holds one function value, which assignment replaces. */
export interface FnCell {
  kind: FnKind;
  call: FnCall;
}

/** A function value: a declared fn, or a closure that sees the names of the scope it was written in. */
export interface FnValue {
  readonly kind: FnKind;
  readonly call: FnCall;
}

/** A reference and the cell it points to. */
export interface RefValue {
  readonly kind: RefKind;
  readonly target: MutableCell;
}

/** Any value that evaluate returns. */
export type Value = Typed | ArrayValue | StructValue | RefValue | FnValue;

/** Whether a value is a function value. */
export function isFnValue(value: Value): value is FnValue {
  return "call" in value;
}

/** Whether a value is an array or a struct, which holds its parts. */
export function isElements(value: Value): value is ArrayValue | StructValue {
  return "elements" in value;
}

export function isRefValue(value: Value): value is RefValue {
  return "target" in value;
}

export function isTyped(value: Value): value is Typed {
  return isScalarKind(value.kind);
}

/** Keeps a number inside the safe integer range. */
