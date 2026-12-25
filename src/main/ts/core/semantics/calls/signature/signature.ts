import type { Range } from "../../types/base/plain.ts";
import { type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { type Result } from "../../../diagnostics/result.ts";
import { ExprKind, type Expr, type FnStatement, type MethodDecl, type Refinement, type ReturnTypeExpr, type TypeExpr, type LetStatement, type TypeBound } from "../../../syntax/base/ast.ts";
import { plainKey } from "./name-keys.ts";
import { collectWrites, outerWrites } from "../../state/writes.ts";
import { type Kind } from "../../types/base/kinds.ts";

/** What the checker knows about a declared function before the program runs. */
export interface FnSignature {
  /** The type parameters, such as T; a call gives one type argument for each, in order. */
  readonly typeParams: readonly string[];
  readonly typeBounds?: readonly TypeBound[]; // The bounds of the type parameters that have one, which each call checks.
  readonly params: readonly TypeExpr[];
  /** True when the first parameter is a receiver, such as &NAME.this. */
  readonly receiver: boolean;
  readonly result: ReturnTypeExpr;
  /** A superset of the names the body writes, directly or through the functions it calls. */
  readonly assigns: ReadonlySet<string>;
  /** The names that the body writes outside its own declarations, directly or through the fns it calls. Undefined when it is not known. */
  readonly outerAssigns?: ReadonlySet<string>;
  /** Set for an out fn: the method, with its body, that a call NAME.f(...) runs. */
  readonly method?: MethodDecl;
  /** The kind of the body, for a method whose return type is inferred. Undefined when it is not known before running. */
  readonly inferred?: Kind;
  /** Set for an extern fn, whose type arguments must be types that a host can pass. */
  readonly host?: boolean;
}

/** What the checker holds for a name: the kind of a variable, or the signature of a function. */
/** A plain-number let, kept under plainKey(name). It lets an assignment of a sized value give the let its sized type. */
export interface PlainLet {
  readonly let: LetStatement;
}

/** What is known of a name beyond its kind, from its let or an if, kept under refinedKey(name), such as each refinement its value satisfies. */
export interface NameFacts {
  readonly refined: readonly Refinement[];
  /** The names of arrays that this index is known to be below the length of, by a narrowing on i < NAME.length. */
  readonly below?: readonly string[];
  /** The fewest elements the array or slice this name holds can have, seen at its let or by a narrowing on NAME.length. */
  readonly minLength?: number;
  /** The names whose sum with this one is known to be at most their type's MAX, by a narrowing on name <= L - other. */
  readonly atMost?: readonly string[];
  /** The names whose sum with this one is known to be at least their type's MIN, by a narrowing on name >= L - other. */
  readonly atLeast?: readonly string[];
  /** The names whose difference from this one is known to be at most I32::MAX, by a narrowing on name <= L + other. */
  readonly minusAtMost?: readonly string[];
  /** The names whose difference from this one is known to be at least I32::MIN, by a narrowing on name >= L + other. */
  readonly minusAtLeast?: readonly string[];
  /** The range of the initializer of a let that is not mut. Only the sum proof reads it, so it satisfies no written refinement. */
  readonly known?: Range;
}

export type NameKind = Kind | undefined | FnSignature | PlainLet | NameFacts;

export function isPlainLet(entry: NameKind): entry is PlainLet { return typeof entry === "object" && "let" in entry; }

export function isNameFacts(entry: NameKind): entry is NameFacts { return typeof entry === "object" && entry !== undefined && "refined" in entry; }

/** Whether an entry holds a kind, rather than a signature, a plain let, or a refinement. */
export function isKindEntry(entry: NameKind): entry is Kind | undefined { return !isSignature(entry) && !isPlainLet(entry) && !isNameFacts(entry); }

/** The names the checker sees at one point. */
export type NameKinds = ReadonlyMap<string, NameKind>;

/** Infers the kind of an expression, as inferKind does in check.ts. Passed in so the two modules do not import each other. */
export type InferKind = (source: string, expr: Expr, kinds: NameKinds) => Result<Kind | undefined, InterpretTuffError>;

/** A function signature is stored under this key, which no variable name can equal. */
export function signatureKey(name: string): string {
  return `fn ${name}`;
}

/**
 * The signature of a declared function. Its assigns set adds the names that the functions it
 * calls assign, which are declared before it, so the set covers calls made through other calls.
 */
export function signatureOf(stmt: FnStatement, kinds: NameKinds, inferred?: Kind): FnSignature {
  const written = new Set<string>();
  const callees = new Set<string>();
  collectWrites(stmt.body, written, callees);
  // A name the body declares is not an outer one, unless a call the body makes writes the outer name of the same spelling.
  const outer = new Set(outerWrites(stmt.body, new Set(stmt.params.map((param) => param.name))));
  for (const callee of callees) {
    const entry = kinds.get(signatureKey(callee));
    if (isSignature(entry)) {
      for (const name of entry.assigns) {
        written.add(name);
        outer.add(name);
      }
    }
  }

  return { typeParams: stmt.typeParams, typeBounds: stmt.typeBounds, params: stmt.params.map((param) => param.type), receiver: stmt.params[0]?.name.endsWith(".this") === true, result: stmt.returnType, assigns: written, outerAssigns: outer, inferred, host: stmt.body.kind === ExprKind.Host };
}

export function isSignature(entry: NameKind): entry is FnSignature {
  // A function value kind has params too, but its mode tells it apart from a signature.
  return typeof entry === "object" && "params" in entry && !("mode" in entry);
}

/** Set in the names of a fn's scope, before its parameters. A bare this takes the names after the last one. */
export const SCOPE_MARK = " scope";

/** The kind of a variable, or undefined when it is not known before running. */
export function variableKind(kinds: NameKinds, name: string): Kind | undefined {
  const entry = kinds.get(name);
  return isKindEntry(entry) ? entry : undefined;
}
