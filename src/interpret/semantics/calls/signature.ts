import { type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { type Result } from "../../../diagnostics/result.ts";
import { ExprKind, StatementKind, type Expr, type FnStatement, type MethodDecl, type ReturnTypeExpr, type TypeExpr, type LetStatement, type TypeBound } from "../../syntax/ast.ts";
import { plainKey } from "../name-keys.ts";
import { operatorExpansion } from "../struct-equality.ts";
import { type Kind } from "../types/kinds.ts";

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
  /** Set for an out fn: the method, with its body, that a call NAME.f(...) runs. */
  readonly method?: MethodDecl;
  /** The kind of the body, for a method whose return type is inferred. Undefined when it is not known before running. */
  readonly inferred?: Kind;
}

/** What the checker holds for a name: the kind of a variable, or the signature of a function. */
/** A plain-number let, kept under plainKey(name). It lets an assignment of a sized value give the let its sized type. */
export interface PlainLet {
  readonly let: LetStatement;
}

export type NameKind = Kind | undefined | FnSignature | PlainLet;

export function isPlainLet(entry: NameKind): entry is PlainLet { return typeof entry === "object" && "let" in entry; }

/** Whether an entry holds a kind, rather than a signature or a plain let. */
export function isKindEntry(entry: NameKind): entry is Kind | undefined { return !isSignature(entry) && !isPlainLet(entry); }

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
  for (const callee of callees) {
    const entry = kinds.get(signatureKey(callee));
    if (isSignature(entry)) {
      for (const name of entry.assigns) written.add(name);
    }
  }

  return { typeParams: stmt.typeParams, typeBounds: stmt.typeBounds, params: stmt.params.map((param) => param.type), receiver: stmt.params[0]?.name.endsWith(".this") === true, result: stmt.returnType, assigns: written, inferred };
}

/**
 * Finds the names a tree writes and the functions it calls, at any depth. It visits every
 * property, so no statement or expression kind can be left out.
 */
// A struct type can reach itself through its methods, so each object is visited once, which keeps the walk finite.
export function collectWrites(node: unknown, written: Set<string>, callees: Set<string>, seen: Set<object> = new Set()): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  // An operator the checker read as another expression writes what that expression writes.
  const expansion = operatorExpansion(node);
  if (expansion !== undefined) collectWrites(expansion, written, callees, seen);

  if (Array.isArray(node)) {
    for (const child of node) collectWrites(child, written, callees, seen);

    return;
  }

  if ("kind" in node && "name" in node && typeof node.name === "string") {
    if (node.kind === StatementKind.Assign || node.kind === StatementKind.AssignElement) written.add(node.name);
    if (node.kind === ExprKind.Call) callees.add(node.name);
  }

  for (const child of Object.values(node)) collectWrites(child, written, callees, seen);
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
