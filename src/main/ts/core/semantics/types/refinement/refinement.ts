// A refinement such as != 0 in I32 != 0: the values of the type that satisfy a comparison with a literal. The static check of a
// let's value is in calls/refinement/, and this file holds what the run checks: each number against the refinement.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { Relation, type Refinement, type SizedType } from "../../../syntax/base/ast.ts";
import { typeName } from "../../../syntax/types/type-name.ts";
import { inRange, literalKind, ValueKind } from "../base/kinds.ts";
import { isTyped, type Value } from "../base/operate.ts";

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

/** The error for a bound outside the range of its type, which is no value of the type, or undefined when the bound is in range. */
export function boundProblem(source: string, type: SizedType): InterpretTuffError | undefined {
  if (type.refinement === undefined || inRange(literalKind(type.suffix), type.refinement.value)) return undefined;

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `the bound ${type.refinement.value} of ${typeName(type)} is outside the range of ${type.suffix}`,
    "a refinement compares the values of its type, and a bound outside the type's range is not one of them.",
    `write a bound inside the range of ${type.suffix}, or use a wider type.`,
  );
}

/** Where a refined value sits, for the message of its error: the let or field that holds it, the stage file that reports it, and the fix. */
export interface Holder {
  readonly where: string;
  readonly file: string;
  readonly fix: (type: string) => string;
}

/** The holder of a refined let's value, which is checked at run time by an annotation. */
export const LET_HOLDER: Holder = {
  where: "the let",
  file: FILES.evaluate,
  fix: (type) => `give the let a value that satisfies ${type}, or change the refinement.`,
};

/** The holder of the value given to a parameter, which a call checks at run time: its message names the parameter. */
export function parameterHolder(name: string): Holder {
  return {
    where: `the parameter "${name}"`,
    file: FILES.evaluate,
    fix: (type) => `pass "${name}" a value that satisfies ${type}, or change the refinement.`,
  };
}

/** The run-time error for a number of the refined type that fails the refinement, or undefined when none applies. */
export function runtimeRefinement(source: string, type: SizedType, value: Value, holder: Holder = LET_HOLDER): InterpretTuffError | undefined {
  if (type.refinement === undefined || !isTyped(value)) return undefined;

  const kind = literalKind(type.suffix);
  const fits = value.kind === kind || (value.kind === ValueKind.Number && inRange(kind, value.value));
  if (!fits || refinementHolds(type.refinement, value.value)) return undefined;

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    holder.file,
    echoInput(source),
    `${value.value} is not allowed by ${typeName(type)} for ${holder.where}`,
    "a refinement keeps only the values that satisfy it, and this value does not.",
    holder.fix(typeName(type)),
  );
}
