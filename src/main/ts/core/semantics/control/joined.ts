import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, type Expr, type LiteralExpr } from "../../syntax/base/ast.ts";
import { isScalarKind, isSizedKind, ValueKind, type Kind } from "../types/base/kinds.ts";
import { isQuery } from "../state/query.ts";
import { fitKind, isTyped, type Value } from "../types/base/operate.ts";

/**
 * The sized type that an if or match result takes when a plain number joins it, recorded by the check
 * so the run can give that number the type. The check records it once per result expression.
 */
const sizedResults = new WeakMap<Expr, ValueKind>();

/**
 * Records the sized type of a result expression whose branches or cases join to it. A plain literal among
 * the branches must fit that type, so it is checked here, in every branch, as a let's annotation would check it.
 */
export function recordSized(expr: Expr, joined: Kind | undefined, branches: readonly Expr[], source: string): InterpretTuffError | undefined {
  if (joined === undefined || !isScalarKind(joined) || !isSizedKind(joined)) return undefined;

  for (const branch of branches) {
    const literal = plainLiteral(branch);
    if (literal === undefined) continue;

    const fit = fitKind(joined, literal.value, source);
    if (!fit.ok) return fit.error;
  }

  if (!isQuery()) sizedResults.set(expr, joined);

  return undefined;
}

/** The plain literal a branch yields, looking through blocks, or undefined when it is not a plain literal. */
function plainLiteral(expr: Expr): LiteralExpr | undefined {
  if (expr.kind === ExprKind.Literal && expr.suffix === "") return expr;
  if (expr.kind === ExprKind.Block) return plainLiteral(expr.result);

  return undefined;
}

/**
 * The value of a result expression at run time. A plain number that the expression joined to a sized type
 * takes that type, and its range is checked, so an out-of-range number is an overflow, as in a let.
 */
export function sizedValue(source: string, expr: Expr, value: Result<Value, InterpretTuffError>): Result<Value, InterpretTuffError> {
  if (!value.ok) return value;

  const kind = sizedResults.get(expr);
  const typed = value.value;
  if (kind === undefined || !isTyped(typed) || typed.kind !== ValueKind.Number) return value;

  const fit = fitKind(kind, typed.value, source);
  if (!fit.ok) return fit;

  return ok({ kind, value: fit.value });
}
