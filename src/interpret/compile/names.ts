// What a name means where it is compiled: a let the compiled code holds in a slot of the run, or a fn.
import type { FnStatement } from "../syntax/ast.ts";

/** A let: the slot that holds its cell, and whether it may be assigned. */
export interface Variable {
  readonly slot: number;
  readonly mutable: boolean;
}

/** A declared fn: the JavaScript name of its body, and the slot each parameter is passed in. */
export interface CompiledFn {
  readonly name: string;
  readonly slots: readonly number[];
  readonly declared: FnStatement;
}

export interface Names {
  readonly variables: ReadonlyMap<string, Variable>;
  readonly functions: ReadonlyMap<string, CompiledFn>;
}

export const NO_NAMES: Names = { variables: new Map(), functions: new Map() };
