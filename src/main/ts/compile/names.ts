// What a name means where it is compiled: a let the compiled code holds in a slot of the run, or a fn.
import type { Expr } from "../core/syntax/ast.ts";
import type { Declaring, DropDecl, Emitter, Variable } from "./emitter.ts";

export type { DropDecl, Variable } from "./emitter.ts";

/** A declared fn: the JavaScript name of its body, and the slot each parameter is passed in. */
export interface CompiledFn extends Declaring {
  readonly name: string;
  readonly slots: readonly number[];
  /** True for a method called by a later method of its struct, which sees the type arguments of the struct. */
  readonly member?: boolean;
  /** The names where the fn was declared, which its body sees and in which its parameters own their values. */
  readonly names?: Names;
}


export interface Names {
  readonly variables: ReadonlyMap<string, Variable>;
  readonly functions: ReadonlyMap<string, CompiledFn>;
  /** The JavaScript name that holds the value of the innermost block, which a yield gives and leaves. */
  readonly yieldsTo?: string;
  /** The variables there were where the fn being written began, which its bare this leaves out. Absent outside any fn. */
  readonly outer?: ReadonlyMap<string, Variable>;
  readonly drops?: readonly DropDecl[];
  /**
   * What a yield or a return leaves behind, since the fn began: the slot of each let of the blocks the code is in, and the
   * JavaScript name of each argument already taken by a call whose later argument the code is in.
   */
  readonly pending?: readonly (number | string)[];
  /** How many of pending are outside the innermost block expression, which a yield keeps. */
  readonly yieldDepth?: number;
}

/** Emits an expression, and gives the name that holds its value. Undefined when it is not compiled yet. */
export type EmitExpression = (emitter: Emitter, names: Names, expr: Expr) => string | undefined;

/** The names a program starts with: args, in slot 0. */
export const ROOT_NAMES: Names = { variables: new Map([["args", { slot: 0, mutable: false }]]), functions: new Map() };
