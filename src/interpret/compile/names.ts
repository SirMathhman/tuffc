// What a name means where it is compiled: a let the compiled code holds in a slot of the run, or a fn.
import type { Expr, FnStatement } from "../syntax/ast.ts";
import type { Emitter } from "./emitter.ts";

/** A let: the slot that holds its cell, and whether it may be assigned. */
export interface Variable {
  readonly slot: number;
  readonly mutable: boolean;
  /** True for out let and out params, and for a let that a method uses: fields of the struct a bare this builds. */
  readonly out?: boolean;
  readonly hidden?: boolean;
}

/** A declared fn: the JavaScript name of its body, and the slot each parameter is passed in. */
export interface CompiledFn {
  readonly name: string;
  readonly slots: readonly number[];
  readonly declared: FnStatement;
  /** True for a method called by a later method of its struct, which sees the type arguments of the struct. */
  readonly member?: boolean;
}

export interface Names {
  readonly variables: ReadonlyMap<string, Variable>;
  readonly functions: ReadonlyMap<string, CompiledFn>;
  /** The JavaScript name that holds the value of the innermost block, which a yield gives and leaves. */
  readonly yieldsTo?: string;
  /** The variables there were where the fn being written began, which its bare this leaves out. Absent outside any fn. */
  readonly outer?: ReadonlyMap<string, Variable>;
}

/** Emits an expression, and gives the name that holds its value. Undefined when it is not compiled yet. */
export type EmitExpression = (emitter: Emitter, names: Names, expr: Expr) => string | undefined;

/** The names a program starts with: args, in slot 0. */
export const ROOT_NAMES: Names = { variables: new Map([["args", { slot: 0, mutable: false }]]), functions: new Map() };
