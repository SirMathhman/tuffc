// A refinement such as != 0 in I32 != 0: the values of the type that satisfy a comparison with a literal. A let checks its
// value against the refinement, before the run when the value is a literal, and at run time otherwise.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../../diagnostics/diagnostic.ts";
import { ExprKind, Relation, type Expr, type Refinement, type SizedType } from "../../../syntax/ast.ts";
import { typeName } from "../../../syntax/types/type-name.ts";
import { inRange, literalKind, ValueKind } from "../kinds.ts";
import { isTyped, type Value } from "../operate.ts";

const HOLDS: ReadonlyMap<Relation, (value: bigint, bound: bigint) => boolean> = new Map([
  [Relation.Equal, (value, bound) => value === bound],
  [Relation.NotEqual, (value, bound) => value !== bound],
  [Relation.Less, (value, bound) => value < bound],
  [Relation.LessEqual, (value, bound) => value <= bound],
  [Relation.Greater, (value, bound) => value > bound],
  [Relation.GreaterEqual, (value, bound) => value >= bound],
]);

/** Whether a number satisfies the refinement. */
export function refinementHolds(refinement: Refinement, value: bigint): boolean {
  return HOLDS.get(refinement.relation)?.(value, refinement.value) === true;
}

/**
 * The static check of the value of a let with a refined annotation. Each literal the value can be is checked against the
 * refinement, through if, block, and match as the literal checks are. Any other value is not checked before the run.
 */
export function refinementProblem(source: string, type: SizedType, value: Expr): InterpretTuffError | undefined {
  if (type.refinement === undefined) return undefined;

  // A bound outside the type's range is no value of the type, so the refinement would not describe the type's values.
  if (!inRange(literalKind(type.suffix), type.refinement.value)) {
    return interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.check,
      echoInput(source),
      `the bound ${type.refinement.value} of ${typeName(type)} is outside the range of ${type.suffix}`,
      "a refinement compares the values of its type, and a bound outside the type's range is not one of them.",
      `write a bound inside the range of ${type.suffix}, or use a wider type.`,
    );
  }

  if (value.kind === ExprKind.Literal) {
    if (refinementHolds(type.refinement, value.value)) return undefined;

    return interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.check,
      echoInput(source),
      `${value.value} is not allowed by ${typeName(type)}`,
      "a let with a refinement keeps only the values that satisfy it, and this literal does not.",
      `give the let a value that satisfies ${typeName(type)}, or change the refinement.`,
    );
  }
  if (value.kind === ExprKind.If) return refinementProblem(source, type, value.thenBranch) ?? refinementProblem(source, type, value.elseBranch);
  if (value.kind === ExprKind.Block) return refinementProblem(source, type, value.result);
  if (value.kind === ExprKind.Match) return value.arms.map((arm) => refinementProblem(source, type, arm.value)).find((problem) => problem !== undefined);

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `the value of the let is not a number literal, so it cannot be checked against ${typeName(type)} before the run`,
    "a refined let checks a literal before the run, and a value read from a name or computed by an expression is not checked yet.",
    `write a number literal that satisfies ${typeName(type)} as the value.`,
  );
}

/** The run-time error for a number of the refined type that fails the refinement, or undefined when none applies. */
export function runtimeRefinement(source: string, type: SizedType, value: Value): InterpretTuffError | undefined {
  if (type.refinement === undefined || !isTyped(value)) return undefined;

  const kind = literalKind(type.suffix);
  const fits = value.kind === kind || (value.kind === ValueKind.Number && inRange(kind, value.value));
  if (!fits || refinementHolds(type.refinement, value.value)) return undefined;

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.evaluate,
    echoInput(source),
    `${value.value} is not allowed by ${typeName(type)}`,
    "a let with a refinement keeps only the values that satisfy it, and this value does not.",
    `give the let a value that satisfies ${typeName(type)}, or change the refinement.`,
  );
}
