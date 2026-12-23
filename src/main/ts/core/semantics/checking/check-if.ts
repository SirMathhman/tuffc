// Conditions and both forms of if, checked without running them.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, StatementKind, type Expr, type IfExpr, type IfStatement, type Statement } from "../../syntax/base/ast.ts";
import { mutableKey } from "../calls/signature/name-keys.ts";
import { joinKinds, typeMismatch } from "../arrays/kind-lengths.ts";
import type { InferKind, NameKinds } from "../calls/signature/signature.ts";
import { recordSized } from "../control/joined.ts";
import { aKind, joinKind, structUnion, ValueKind, type Kind } from "../types/base/kinds.ts";
import { narrowBranch } from "./narrow.ts";

/** Checks statements in order, as checkStatements does in check.ts. Passed in so the two modules do not import each other. */
type CheckStatements = (source: string, statements: readonly Statement[], kinds: NameKinds) => Result<NameKinds, InterpretTuffError>;

/** Checks the condition of an if. It must be a boolean when its kind is known before running. */
export function checkCondition(
  source: string,
  condition: Expr,
  kinds: NameKinds,
  keyword: string,
  inferKind: InferKind,
): Result<undefined, InterpretTuffError> {
  const kind = inferKind(source, condition, kinds);
  if (!kind.ok) return kind;
  if (kind.value !== undefined && kind.value !== ValueKind.Boolean) {
    return err(
      typeMismatch(
        source,
        `the condition of "${keyword}" is ${aKind(kind.value)}, but a boolean is required`,
        "if and while branch on a boolean, and this condition is not one.",
        `make the condition a boolean, such as a comparison like 1 < 2, or true or false.`,
      ),
    );
  }

  return ok(undefined);
}

/** Checks the statement form of if. Both branches are checked, since only one runs. */
export function checkStatementIf(
  source: string,
  stmt: IfStatement,
  kinds: NameKinds,
  inferKind: InferKind,
  checkStatements: CheckStatements,
): Result<undefined, InterpretTuffError> {
  const condition = checkCondition(source, stmt.condition, kinds, "if", inferKind);
  if (!condition.ok) return condition;

  const thenPart = checkStatements(source, stmt.thenBranch, narrowBranch(kinds, stmt.condition, true));
  if (!thenPart.ok) return thenPart;

  if (stmt.elseBranch !== undefined) {
    const elsePart = checkStatements(source, stmt.elseBranch, narrowBranch(kinds, stmt.condition, false));
    if (!elsePart.ok) return elsePart;
  }

  return ok(undefined);
}

/**
 * The names that the statements after an if see. An if without an else whose then-branch ends in a return or a yield leaves
 * the block there, so the statements after it run only when the condition is false, and see the else-branch's narrowing.
 */
export function kindsAfterIf(stmt: IfStatement, kinds: NameKinds): NameKinds {
  const last = stmt.thenBranch[stmt.thenBranch.length - 1];
  const leaves = last?.kind === StatementKind.Return || last?.kind === StatementKind.Yield;
  if (stmt.elseBranch !== undefined || !leaves) return kinds;

  // A mut name is never narrowed, so the statements after the if see it as it was.
  const tested = stmt.condition.kind === ExprKind.Is && stmt.condition.operand.kind === ExprKind.Identifier ? stmt.condition.operand.name : undefined;
  if (tested !== undefined && kinds.has(mutableKey(tested))) return kinds;

  return narrowBranch(kinds, stmt.condition, false);
}

/**
 * Checks an if-expression without running it. Both branches are checked, since
 * only one of them runs. The branches must have the same kind when both are known.
 */
export function checkIf(
  source: string,
  expr: IfExpr,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  const condition = checkCondition(source, expr.condition, kinds, "if", inferKind);
  if (!condition.ok) return condition;

  const thenKind = inferKind(source, expr.thenBranch, narrowBranch(kinds, expr.condition, true));
  if (!thenKind.ok) return thenKind;

  const elseKind = inferKind(source, expr.elseBranch, narrowBranch(kinds, expr.condition, false));
  if (!elseKind.ok) return elseKind;

  const thenType = thenKind.value;
  const elseType = elseKind.value;
  if (thenType !== undefined && elseType !== undefined && (joinKind(thenType, elseType) ?? structUnion(thenType, elseType)) === undefined) {
    return err(
      typeMismatch(
        source,
        `the branches of "if" must have the same type, but the then branch is ${aKind(thenType)} and the else branch is ${aKind(elseType)}`,
        "an if yields one value, so both of its branches must have one type.",
        `make both branches the same type, such as 2 and 3, or true and false.`,
      ),
    );
  }

  const joined = joinKinds(thenType, elseType);
  const problem = recordSized(expr, joined, [expr.thenBranch, expr.elseBranch], source);
  return problem === undefined ? ok(joined) : err(problem);
}
