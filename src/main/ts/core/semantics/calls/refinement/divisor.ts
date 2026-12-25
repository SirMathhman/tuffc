// The static proof that the divisor of / is not zero. A divisor is proven by a literal that is not 0, or by a name whose refinement
// implies != 0, which a refined let or a narrowing by an if gives it. Any other divisor is refused before the run.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, type Result } from "../../../diagnostics/result.ts";
import { ExprKind, Relation, type BinaryExpr, type Expr, type Refinement } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { refinedKey } from "../signature/name-keys.ts";
import { isNameFacts, type InferKind, type NameKinds } from "../signature/signature.ts";
import { isScalarKind, isSizedKind, suffixOf, type Kind } from "../../types/base/kinds.ts";
import { impliesRefinement } from "../../types/refinement/implies.ts";
import { rightScope } from "./narrow.ts";
import { isQuery } from "../../state/query.ts";

/** The refinement that every proven divisor satisfies. */
const NOT_ZERO: Refinement = { relation: Relation.NotEqual, value: 0n };

/** Whether the divisor, of the given kind, is proven not to be zero by the names the checker holds. */
function proven(divisor: Expr, kind: Kind | undefined, kinds: NameKinds): boolean {
  if (divisor.kind === ExprKind.Literal) return divisor.value !== 0n;
  if (divisor.kind !== ExprKind.Identifier || kind === undefined || !isScalarKind(kind) || !isSizedKind(kind)) return false;

  const entry = kinds.get(refinedKey(divisor.name));
  if (!isNameFacts(entry)) return false;

  return entry.refined.some((given) => impliesRefinement(given, NOT_ZERO, suffixOf(kind)));
}

/**
 * The error for a divisor of / that is not proven non-zero, or undefined when it is. A query of kinds gives no error, since it
 * only reads the kinds that the check of the same expression has already refused.
 */
export function divisorProblem(source: string, divisor: Expr, kind: Kind | undefined, kinds: NameKinds): InterpretTuffError | undefined {
  if (isQuery() || proven(divisor, kind, kinds)) return undefined;

  return interpretError(
    InterpretTuffReason.DivisionByZero,
    FILES.check,
    echoInput(source),
    "the divisor of / is not proven to be non-zero before the run",
    "a division by zero has no result, so the checker must see that the divisor is not 0: a literal that is not 0, or a name refined by != 0.",
    "divide by a literal that is not 0, or by a name declared with a refinement such as let y : I32 != 0 = ..., or divide inside if (y != 0) { ... }, when y is not mut.",
  );
}

/**
 * The kind of the right operand of a binary operator. The right operand of / must also be proven non-zero, so its check is made
 * here, where the operand is inferred.
 */
export function divisorKind(source: string, expr: BinaryExpr, kinds: NameKinds, inferKind: InferKind): Result<Kind | undefined, InterpretTuffError> {
  const right = inferKind(source, expr.right, rightScope(kinds, expr));
  if (expr.op !== Operator.Divide) return right;

  return right.andThen((kind) => {
    const unproven = divisorProblem(source, expr.right, kind, kinds);
    return unproven === undefined ? right : err(unproven);
  });
}
