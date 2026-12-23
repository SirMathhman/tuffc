// What the standalone compiler writes as it goes: the lines of JavaScript, and what each Tuff name is in them. Only names the
// compiler makes, numbers, and its own strings are written, so no text of the source becomes code.
import type { TypeTable } from "../../core/semantics/query.ts";
import { ValueKind } from "../../core/semantics/types/kinds.ts";
import type { Expr, Statement } from "../../core/syntax/ast.ts";

export interface Writer {
  readonly lines: string[];
  readonly types: TypeTable;
  names: number;
}

/** A let or a parameter: its JavaScript name, and the type it holds. */
export interface Local {
  readonly name: string;
  readonly kind: ValueKind;
}

export interface Fn {
  readonly name: string;
  readonly params: readonly ValueKind[];
  readonly result: ValueKind;
}

/** The block expression a yield leaves: the name that holds its value, which also names its label. */
export interface Target {
  readonly name: string;
  readonly kind: ValueKind;
}

export interface Env {
  readonly locals: ReadonlyMap<string, Local>;
  readonly fns: ReadonlyMap<string, Fn>;
  readonly yields?: Target;
  /** The type the fn being written returns. Absent outside any fn. */
  readonly returns?: ValueKind;
}

/** The value of an expression: the JavaScript that reads it, which has no effect, and its type. */
export interface Emitted {
  readonly js: string;
  readonly kind: ValueKind;
}

export function fresh(writer: Writer, prefix: string): string {
  writer.names += 1;
  return `${prefix}${writer.names}`;
}

/** Writes a const that holds the value of js now, before anything later can change what it reads. */
export function hold(writer: Writer, js: string, kind: ValueKind): Emitted {
  const name = fresh(writer, "t");
  writer.lines.push(`const ${name} = ${js};`);
  return { js: name, kind };
}

/** The type of an expression, when it is a single value this backend holds. */
export function scalarKind(writer: Writer, expr: Expr): ValueKind | undefined {
  const kind = writer.types.get(expr);
  return typeof kind === "string" ? kind : undefined;
}

/** Emits an expression. Passed in to the modules that the expression emitter calls, so they do not import it. */
export type EmitExpression = (writer: Writer, env: Env, expr: Expr) => Emitted | undefined;

/** Emits statements in order, and gives the names they leave. Passed in as the expression emitter is. */
export type EmitStatements = (writer: Writer, env: Env, statements: readonly Statement[]) => Env | undefined;
