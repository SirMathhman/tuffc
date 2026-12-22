// Splits a chain of [index] and .field suffixes into what it starts from and its steps.
import { ExprKind, type Accessor, type Expr } from "./ast.ts";

/** A chain such as a[0].x: the expression it starts from, and the steps from the outside in. */
// eslint-disable-next-line functional/type-declaration-immutability -- the path is built once from the parsed tree and never mutated
export interface AccessChain {
  readonly root: Expr;
  readonly path: readonly Accessor[];
}

export function accessChain(expr: Expr): AccessChain {
  if (expr.kind !== ExprKind.Index && expr.kind !== ExprKind.Field) return { root: expr, path: [] };

  const inner = accessChain(expr.target);
  const step = expr.kind === ExprKind.Index ? { index: expr.index } : { field: expr.name };

  return { root: inner.root, path: [...inner.path, step] };
}

/** The index expressions among the steps, which are evaluated when the path is followed. */
export function indexesOf(path: readonly Accessor[]): readonly Expr[] {
  return path.flatMap((step) => ("index" in step ? [step.index] : []));
}

/** A chain as it is written, such as p.r or a[...], for a message. */
export function placeText(expr: Expr): string {
  if (expr.kind === ExprKind.Identifier) return expr.name;
  if (expr.kind === ExprKind.Field) return `${placeText(expr.target)}.${expr.name}`;
  if (expr.kind === ExprKind.Index) return `${placeText(expr.target)}[...]`;

  return "value";
}
