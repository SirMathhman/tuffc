import { TypeKind, type BinaryExpr, type Expr, type FnParam, type TypeExpr } from "../syntax/ast.ts";

/**
 * The record of the == and != that the checker reads as another expression, and the names of the eq fn of each struct.
 * Every pass after the checker reads the record, so none of them decides again what an operator means.
 */

const expansions = new WeakMap<object, Expr>();

/** Records what the checker read the operator expr as. The first record stands, so a later pass cannot change it. */
export function recordOperatorExpansion(expr: BinaryExpr, expansion: Expr): void {
  if (!expansions.has(expr)) expansions.set(expr, expansion);
}

/** The expression that node stands for, when node is an operator the checker read as one. */
export function operatorExpansion(node: object): Expr | undefined {
  return expansions.get(node);
}

/** The name under which the eq of struct is stored. The space keeps it out of the names a program can write. */
export function structEqKey(struct: string): string {
  return `eq ${struct}`;
}

/** The name under which the drop of struct is stored, the same way as its eq. */
export function structDropKey(struct: string): string {
  return `drop ${struct}`;
}

/**
 * The struct that a fn drops, when the fn is named drop and takes its struct by value as its receiver (W.this). Undefined
 * for any other fn.
 */
export function droppedStructOf(name: string, params: readonly FnParam[]): string | undefined {
  const receiver = params[0];
  if (name !== "drop" || receiver === undefined || !receiver.name.endsWith(".this")) return undefined;

  return receiver.type.kind === TypeKind.Struct ? receiver.type.name : undefined;
}

/**
 * The struct that a fn compares, when its parameters are exactly (&T.this, other : &T) with no type parameters. Undefined
 * for any other form.
 */
export function comparedStruct(params: readonly TypeExpr[], receiver: boolean, typeParams: readonly string[]): string | undefined {
  if (!receiver || typeParams.length !== 0 || params.length !== 2) return undefined;

  const first = params[0];
  if (first === undefined || first.kind !== TypeKind.Ref || first.referent.kind !== TypeKind.Struct) return undefined;

  const struct = first.referent.name;
  const exact = params.every((type) => type.kind === TypeKind.Ref && !type.writable && type.referent.kind === TypeKind.Struct && type.referent.name === struct);

  return exact ? struct : undefined;
}

/** The struct that the fn name compares, when the fn is named eq and has the exact form for a struct. Undefined otherwise. */
export function eqStructOf(name: string, params: readonly FnParam[], typeParams: readonly string[]): string | undefined {
  if (name !== "eq") return undefined;

  return comparedStruct(params.map((param) => param.type), params[0]?.name.endsWith(".this") === true, typeParams);
}
