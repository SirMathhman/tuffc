// The check of a match case that names a variable or a string, which is the comparison that == would make.
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { FILES, InterpretTuffReason, interpretError, echoInput, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { eachResult } from "../../../diagnostics/result-loops.ts";
import { ExprKind, type BinaryExpr, type MatchExpr } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import type { InferKind, NameKinds } from "../../calls/signature/signature.ts";
import { isComparedCase } from "../../control/match.ts";
import { operatorExpansion, recordOperatorExpansion } from "../../state/struct-equality.ts";
import { aKind, isStructKind, isText, type Kind } from "../../types/base/kinds.ts";
import { operandProblem } from "../../types/base/operate.ts";
import { checkEquality } from "./check-equality.ts";

/**
 * Checks each case that names a variable or a string as the comparison value == case. A struct comparison is recorded on the
 * case, for the later passes to read.
 */
export function checkComparedCases(
  source: string,
  expr: MatchExpr,
  scrutinee: Kind | undefined,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<undefined, InterpretTuffError> {
  return eachResult(expr.arms, (arm) => {
    const { pattern } = arm;
    if (pattern === undefined || !isComparedCase(pattern)) return ok(undefined);

    return inferKind(source, pattern, kinds).andThen((given) => {
      if (scrutinee === undefined || given === undefined || (isText(scrutinee) && isText(given))) return ok(undefined);

      const name = pattern.kind === ExprKind.Identifier ? `case ${pattern.name}` : "a string case";
      if (!isStructKind(scrutinee) || !isStructKind(given) || scrutinee.struct.name !== given.struct.name) {
        return operandProblem(Operator.Equal, scrutinee, given) === undefined ? ok(undefined) : err(mismatchedCase(source, name, scrutinee, given));
      }

      if (expr.scrutinee.kind !== ExprKind.Identifier) return err(unnamedScrutinee(source, name, scrutinee));

      const comparison: BinaryExpr = { kind: ExprKind.Binary, op: Operator.Equal, left: expr.scrutinee, right: pattern };
      const struct = checkEquality(source, comparison, scrutinee, given, kinds, inferKind);
      if (struct === undefined) return ok(undefined);

      return struct.match(
        (): Result<undefined, InterpretTuffError> => {
          const expansion = operatorExpansion(comparison);
          if (expansion !== undefined) recordOperatorExpansion(arm, expansion);

          return ok(undefined);
        },
        (error) => err(interpretError(error.reason, FILES.check, echoInput(source), `${name} cannot compare the structs: ${error.cause}`, error.why, error.fix)),
      );
    });
  }).map(() => undefined);
}

/** The error for a case whose value cannot equal the value of match, because of their kinds. */
function mismatchedCase(source: string, name: string, scrutinee: Kind, given: Kind): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `${name} is ${aKind(given)}, but the value of match is ${aKind(scrutinee)}`,
    "a case matches only a value of its own type, and these two types differ or cannot be compared.",
    "write the case with a value of the type of the value of match, or use case _ => value; to match any value.",
  );
}

/** The error for a struct case where the value of match is not a variable. */
function unnamedScrutinee(source: string, name: string, scrutinee: Kind): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `${name} compares a struct, but the value of match is ${aKind(scrutinee)} that is not a variable`,
    "a struct is compared only between two variables, and the value of match has no name.",
    "bind the value to a name with let first, such as let v = value; and then write match (v) { ... }.",
  );
}
