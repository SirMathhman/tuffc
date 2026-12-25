// The check of a match case that names a variable or a string, which is the comparison that == would make.
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { FILES, interpretError, echoInput, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { eachResult } from "../../../diagnostics/result-loops.ts";
import { ExprKind, type BinaryExpr, type MatchExpr } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import type { InferKind, NameKinds } from "../../calls/signature/signature.ts";
import { isComparedCase } from "../../control/match.ts";
import { operatorExpansion, recordOperatorExpansion } from "../../state/struct-equality.ts";
import { isText, type Kind } from "../../types/base/kinds.ts";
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
  return eachResult(expr.arms, ({ pattern }) => {
    if (pattern === undefined || !isComparedCase(pattern)) return ok(undefined);

    return inferKind(source, pattern, kinds).andThen((given) => {
      if (scrutinee === undefined || given === undefined || (isText(scrutinee) && isText(given))) return ok(undefined);

      const comparison: BinaryExpr = { kind: ExprKind.Binary, op: Operator.Equal, left: expr.scrutinee, right: pattern };
      const struct = checkEquality(source, comparison, scrutinee, given, kinds, inferKind);
      if (struct !== undefined) {
        return struct.map(() => {
          const expansion = operatorExpansion(comparison);
          if (expansion !== undefined) recordOperatorExpansion(pattern, expansion);

          return undefined;
        });
      }

      const problem = operandProblem(Operator.Equal, scrutinee, given);
      return problem === undefined ? ok(undefined) : err(interpretError(problem.reason, FILES.check, echoInput(source), problem.cause, problem.why, problem.fix));
    });
  }).map(() => undefined);
}
