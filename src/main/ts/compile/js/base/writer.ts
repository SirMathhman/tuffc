// What the standalone compiler writes as it goes: the lines of JavaScript, and what each Tuff name is in them. Only names the
// compiler makes, numbers, and its own strings are written, so no text of the source becomes code.

import { type Range } from "../../../core/semantics/types/base/plain.ts";
import { InterpretTuffReason } from "../../../core/diagnostics/reason.ts";
import type { Bindings } from "../../../core/syntax/types/instantiate.ts";
import type { Kind, ValueKind } from "../../../core/semantics/types/base/kinds.ts";
import type { Expr, Statement, TypeExpr } from "../../../core/syntax/base/ast.ts";

/** The kind of each expression, as the check recorded it. */
export interface KindTable {
  get(expr: Expr): Kind | undefined;
}

/** Why a program is refused: the reason of the diagnostic, and what failed, why, and how to fix it. */
export interface Refusal {
  readonly reason: InterpretTuffReason;
  readonly cause: string;
  readonly why: string;
  readonly fix: string;
}

/**
 * The refusal of a write to a part of a name the checker refuses before the run: a name without mut, or a shared reference
 * in the way. The compiler reaches one only if the checker has a hole, so the program is not written.
 */
export const CHECKED_WRITE: Refusal = {
  reason: InterpretTuffReason.InternalError,
  cause: "a write to a part of a name reaches a place that the checker refuses before the run, so the compiler was asked to write code for it",
  why: "the checker refuses every write to a part of a name declared without mut, and every write through a shared reference, before the run.",
  fix: "report the source as a bug in tuffc.",
};

/**
 * The refusal of a * that the checker refuses before the run. The compiler reaches one only if the checker has a hole, so
 * the program is not written rather than written to fail at run time.
 */
export const CHECKED_DEREF: Refusal = {
  reason: InterpretTuffReason.InternalError,
  cause: "a * reaches a value that the checker refuses before the run, so the compiler was asked to write code for it",
  why: "the checker refuses every * that reaches a non-reference, that reads or writes a value which is not copy, or that writes through a shared reference, before the run.",
  fix: "report the source as a bug in tuffc.",
};

/**
 * The refusal of a ! that the checker refuses before the run, on a value which is not a boolean. The compiler reaches one only
 * if the checker has a hole, so the program is not written rather than written to fail at run time.
 */
export const CHECKED_NOT: Refusal = {
  reason: InterpretTuffReason.InternalError,
  cause: "a ! reaches a value that is not a boolean, which the checker refuses before the run, so the compiler was asked to write code for it",
  why: "the checker refuses every ! of a value that is not a boolean, before the run.",
  fix: "report the source as a bug in tuffc.",
};

/**
 * The refusal of a match, or a let of a pattern, that the checker refuses before the run because it does not cover its value.
 * The compiler reaches one only if the checker has a hole, so the program is not written rather than written to fail.
 */
export const CHECKED_MATCH: Refusal = {
  reason: InterpretTuffReason.InternalError,
  cause: "a let of a pattern does not take its value, which the checker refuses before the run, so the compiler was asked to write code for it",
  why: "the checker refuses every let whose pattern does not take the value, before the run.",
  fix: "report the source as a bug in tuffc.",
};

/** The refusal of a plain number that goes to a union with no single member to take it, which the checker refuses before the run. */
export const CHECKED_MEMBER: Refusal = {
  reason: InterpretTuffReason.InternalError,
  cause: "a plain number goes to a union with no single member that takes it, so the compiler was asked to write code for a value the checker should have refused",
  why: "the checker refuses every plain number that goes to a union unless one member takes it, before the run.",
  fix: "report the source as a bug in tuffc.",
};

export interface Writer {
  readonly lines: string[];
  readonly types: KindTable;
  /** The type each type parameter stands for, in the instance being written. */
  bindings: Bindings;
  /** The lines of generic instances, by the line that marks where each goes. */
  readonly inserts: Map<string, string[]>;
  instances: number;
  /** The host functions that the program calls, by the names of its extern fns. */
  readonly hosts: Set<string>;
  /** Why the program has no JavaScript, when more is known than that a construct of it is not written. */
  refusal?: Refusal;
  /** The fn that drops each owned type, by its name, which a value that forgets the type carries. */
  readonly ownedDrops: Map<string, string>;
  /** The kinds of the fn values whose fn declares no result, which a fn value of the run does not carry. */
  readonly unannotated: WeakSet<object>;
  /** The fns written already named, because a fn of their run calls them ahead of their place. */
  readonly namedAhead: Map<Statement, Fn>;
  /** The generic fns declared ahead of their place, whose own statement declares nothing more. */
  readonly hoistedGenerics: Set<Statement>;
  /** For each fn of a run with generic fns declared ahead, the fns those see, which each joins once it is declared. */
  readonly aheadViews: Map<Statement, Map<string, Fn>>;
  /** The bindings that the type of a let may name, which a fn nested in a generic fn does not have. */
  lets: Bindings;
  /** The names borrowed anywhere, which are boxed. */
  readonly borrowed: ReadonlySet<string>;
  /** The fns that a drop of an owned type calls, which drop only the parts of what they take. */
  readonly consumers: ReadonlySet<string>;
  readonly hasDrops: boolean;
  /** The type each union tag of the program stands for. */
  readonly tags: Map<number, string>;
  /** The order each struct is first met in, by its id, which names it in a tag. */
  readonly structs: Map<number, number>;
  /** The methods written so far, and the lines of them, which run before the program. */
  readonly methods: Map<string, Fn>;
  readonly prelude: string[];
  /** For each module written so far, by the id of its struct, the kind of each module that its methods name. */
  readonly moduleKinds: Map<number, ReadonlyMap<string, Kind>>;
  names: number;
}

/** A let or a parameter: its JavaScript name, and the type it holds. */
export interface Local {
  /** The JavaScript that reads and writes the value. */
  readonly name: string;
  /** The box that holds it, for a name that is borrowed somewhere. */
  readonly box?: string;
  /** The place of the value in the box, which is 0 when not given. */
  readonly key?: string;
  readonly kind: Kind;
  /** Whether the parts of the value may be assigned. */
  readonly mutable: boolean;
  /** The flag set when the value moves out of the name, for a name that owns a value with a drop. */
  readonly moved?: string;
}

export interface Fn {
  readonly name: string;
  readonly params: readonly Kind[];
  readonly result: Kind;
  /** Set for a fn that declares no result type. */
  readonly inferred?: boolean;
  /** Set for a generic fn, which is no function itself: gives the one for a set of type arguments. */
  readonly instance?: (typeArgs: readonly TypeExpr[], drops: Drops) => Fn | undefined;
  /** Set for a fn that is written when it is first used, though it is not generic. */
  readonly deferred?: boolean;
}

/** A fn that drops: its JavaScript name, and the type it takes. */
export interface Drop {
  readonly name: string;
  readonly kind: Kind;
  /** Set for a generic drop: the name of the one for a value of the kind. */
  readonly resolve?: (kind: Kind) => string | undefined;
}

export type Drops = ReadonlyMap<string, Drop>;

/** A drop still due: the name that owns the value, the drops seen where it was declared, and the statement it follows. */
export interface Pending {
  readonly local: Local;
  readonly drops: Drops;
  readonly last: number;
  /** True when only the parts of the value are dropped. */
  readonly shallow?: boolean;
}

/** The drops that one block, or the parameters of one fn, still owe. */
export type Frame = Pending[];

/** The block expression a yield leaves: the name that holds its value, which also names its label. */
export interface Target {
  readonly name: string;
  readonly kind: Kind;
  /** How many frames are outside the block, which the yield does not leave. */
  readonly depth: number;
}

/** The loop a break or a continue acts on: its label, and how many frames are outside its body. */
export interface Loop {
  readonly label: string;
  readonly depth: number;
}

export interface Env {
  readonly locals: ReadonlyMap<string, Local>;
  readonly fns: ReadonlyMap<string, Fn>;
  readonly yields?: Target;
  /** Absent outside the body of any loop. */
  readonly loop?: Loop;
  /** The type the fn being written returns. Absent outside any fn. */
  readonly returns?: Kind;
  readonly drops: Drops;
  readonly frames: readonly Frame[];
  /** How many frames are outside the fn being written, which a return does not leave. */
  readonly fnDepth: number;
}

/** The value of an expression: the JavaScript that reads it, which has no effect, and its type. */
export interface Emitted {
  readonly js: string;
  readonly kind: Kind;
  /** The range of a plain number, as the check found it. */
  readonly range?: Range;
}

export function fresh(writer: Writer, prefix: string): string {
  writer.names += 1;
  return `${prefix}${writer.names}`;
}

/** The key of the drop that a value carries. No field can have it. */
export const DROP_KEY = JSON.stringify("&drop");

/**
 * The JavaScript of a reference to the place key in container. A copy shares what has the key "&", which no field can have, so
 * every reference is written here. table is the methods of a contract object.
 */
export function referenceJs(container: string, key: string | number, table?: string): string {
  return `{ "&": 1, o: ${container}, k: ${key}${table === undefined ? "" : `, vt: ${table}`} }`;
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
export type EmitStatements = (writer: Writer, env: Env, statements: readonly Statement[], result?: Expr) => Env | undefined;
