// What the standalone compiler writes as it goes: the lines of JavaScript, and what each Tuff name is in them. Only names the
// compiler makes, numbers, and its own strings are written, so no text of the source becomes code.
import type { TypeTable } from "../../../core/semantics/query.ts";
import type { Kind, ValueKind } from "../../../core/semantics/types/kinds.ts";
import type { Expr, Statement } from "../../../core/syntax/ast.ts";

export interface Writer {
  readonly lines: string[];
  readonly types: TypeTable;
  /** The names borrowed anywhere, which are boxed. */
  readonly borrowed: ReadonlySet<string>;
  names: number;
}

/** A let or a parameter: its JavaScript name, and the type it holds. */
export interface Local {
  /** The JavaScript that reads and writes the value. */
  readonly name: string;
  /** The box that holds it, for a name that is borrowed somewhere. */
  readonly box?: string;
  readonly kind: Kind;
  /** Whether the parts of the value may be assigned. */
  readonly mutable: boolean;
}

export interface Fn {
  readonly name: string;
  readonly params: readonly Kind[];
  readonly result: Kind;
}

/** The block expression a yield leaves: the name that holds its value, which also names its label. */
export interface Target {
  readonly name: string;
  readonly kind: Kind;
}

export interface Env {
  readonly locals: ReadonlyMap<string, Local>;
  readonly fns: ReadonlyMap<string, Fn>;
  readonly yields?: Target;
  /** The type the fn being written returns. Absent outside any fn. */
  readonly returns?: Kind;
}

/** The value of an expression: the JavaScript that reads it, which has no effect, and its type. */
export interface Emitted {
  readonly js: string;
  readonly kind: Kind;
}

export function fresh(writer: Writer, prefix: string): string {
  writer.names += 1;
  return `${prefix}${writer.names}`;
}

/** Writes the let of a Tuff name that starts as js, in a box when the name is borrowed somewhere. */
export function declare(writer: Writer, source: string, js: string, kind: Kind, mutable: boolean): Local {
  const name = fresh(writer, "x");
  if (!writer.borrowed.has(source)) {
    writer.lines.push(`let ${name} = ${js};`);
    return { name, kind, mutable };
  }

  writer.lines.push(`const ${name} = [${js}];`);
  return { name: `${name}[0]`, box: name, kind, mutable };
}

/** Writes a const that holds the value of js now, before anything later can change what it reads. */
export function hold(writer: Writer, js: string, kind: Kind): Emitted {
  const name = fresh(writer, "t");
  writer.lines.push(`const ${name} = ${js};`);
  return { js: name, kind };
}

/** Emits an expression. Passed in to the modules that the expression emitter calls, so they do not import it. */
export type EmitExpression = (writer: Writer, env: Env, expr: Expr) => Emitted | undefined;

/** Emits statements in order, and gives the names they leave. Passed in as the expression emitter is. */
export type EmitStatements = (writer: Writer, env: Env, statements: readonly Statement[]) => Env | undefined;
