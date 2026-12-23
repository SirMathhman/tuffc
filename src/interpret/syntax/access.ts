// Splits a chain of [index] and .field suffixes into what it starts from and its steps.
import { ExprKind, type Accessor, type Expr } from "./ast.ts";

/** A chain such as a[0].x: the expression it starts from, and the steps from the outside in. */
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

/** Whether an expression names a place that holds its value, so reading it makes nothing new. */
export function isPlace(expr: Expr): boolean {
  return expr.kind === ExprKind.Identifier || expr.kind === ExprKind.Index || expr.kind === ExprKind.Field || expr.kind === ExprKind.Deref || expr.kind === ExprKind.ThisScope;
}

/** Whether an expression makes a new value, which nothing else holds: a temporary that ends where it is not taken. */
export function isFresh(expr: Expr): boolean {
  if (expr.kind === ExprKind.Call || expr.kind === ExprKind.Struct || expr.kind === ExprKind.Array) return true;
  if (expr.kind === ExprKind.Block) return isFresh(expr.result);
  if (expr.kind === ExprKind.If) return isFresh(expr.thenBranch) && isFresh(expr.elseBranch);

  return expr.kind === ExprKind.Match && expr.arms.every((arm) => isFresh(arm.value));
}

/** Whether an expression makes a value that only it holds: a new one, or a part taken from a new one. */
export function isTemporary(expr: Expr): boolean {
  if (expr.kind === ExprKind.Index || expr.kind === ExprKind.Field) return isFresh(accessChain(expr).root);

  return isFresh(expr);
}
