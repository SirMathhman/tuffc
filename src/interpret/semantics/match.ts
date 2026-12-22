import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, type Expr, type MatchArm, type MatchExpr } from "../syntax/ast.ts";
import { joinKinds, typeMismatch } from "./arrays/kind-lengths.ts";
import type { EvaluateExpr } from "./arrays/evaluate-array.ts";
import type { Scope } from "./scope.ts";
import { aKind, isRefKind, isScalarKind, isStructKind, literalKind, joinKind, ValueKind, type Kind } from "./types/kinds.ts";
import { fitKind, isTyped, type Typed, type Value } from "./types/operate.ts";

/**
 * Checks one case pattern against the kind of the matched value, when both are known before
 * running. A boolean case needs a boolean value. A number case needs a number value, with the
 * same suffix when it has one, and it must fit the value's type.
 */
export function patternProblem(
  source: string,
  scrutinee: Kind | undefined,
  pattern: Expr,
): Result<undefined, InterpretTuffError> {
  if (scrutinee === undefined) return ok(undefined);
  if (pattern.kind === ExprKind.Boolean) {
    if (scrutinee === ValueKind.Boolean) return ok(undefined);

    return err(
      typeMismatch(
        source,
        `a case is a boolean, but the value of match is ${aKind(scrutinee)}`,
        "a boolean case matches only a boolean value, and the value of match is not one.",
        `write a number case such as 1, or give match a boolean value.`,
      ),
    );
  }
  // The parser accepts only number and boolean literals as patterns, so anything else is a literal.
  if (pattern.kind !== ExprKind.Literal) return ok(undefined);

  if (!isScalarKind(scrutinee) || scrutinee === ValueKind.Boolean) {
    return err(
      typeMismatch(
        source,
        `a case is a number, but the value of match is ${aKind(scrutinee)}`,
        "a number case matches only a number value, and the value of match is not one.",
        `give match a number value, or write the case as true or false.`,
      ),
    );
  }

  const kind = pattern.suffix === "" ? scrutinee : literalKind(pattern.suffix);
  if (kind !== scrutinee) {
    return err(
      typeMismatch(
        source,
        `the case is ${aKind(kind)}, but the value of match is ${aKind(scrutinee)}`,
        "a case must have the type of the value of match, so the two can be compared.",
        `write the case with the type of the value of match, such as 1 for a number or 2U8 for a U8.`,
      ),
    );
  }

  const fit = fitKind(scrutinee, pattern.value, source);
  if (!fit.ok) return err(fit.error);

  return ok(undefined);
}

/**
 * The first problem with a match that is known before running: a matched value that is not a
 * number or boolean, cases that do not cover every value, or a case that does not fit the value.
 */
export function matchProblem(
  source: string,
  scrutinee: Kind | undefined,
  arms: readonly MatchArm[],
): InterpretTuffError | undefined {
  if (scrutinee !== undefined && isRefKind(scrutinee)) {
    return interpretError(
      InterpretTuffReason.ReferenceMisuse,
      FILES.check,
      echoInput(source),
      `the value of match is ${aKind(scrutinee)}, but a number or boolean is required`,
      "match compares a number or a boolean, and a reference is neither.",
      "match on the value it refers to, such as match (*r) { case _ => 1; }.",
    );
  }
  if (scrutinee !== undefined && !isScalarKind(scrutinee)) {
    return typeMismatch(
      source,
      `the value of match is ${aKind(scrutinee)}, but a number or boolean is required`,
      "match compares a number or a boolean, and a struct or an array is neither.",
      isStructKind(scrutinee)
        ? `match on one field of the struct, such as match (p.x) { case _ => 1; }.`
        : `match on one element of the array, such as match (a[0]) { case _ => 1; }.`,
    );
  }
  if (!coversEveryValue(arms)) return notCovered(source);

  for (const arm of arms) {
    if (arm.pattern !== undefined) {
      const pattern = patternProblem(source, scrutinee, arm.pattern);
      if (!pattern.ok) return pattern.error;
    }
  }

  return undefined;
}

/**
 * The kind of a match from the kinds of its cases. Every known kind must be the same type. The
 * result keeps the lengths of the cases only when they agree.
 */
export function armsKind(source: string, kinds: readonly (Kind | undefined)[]): Result<Kind | undefined, InterpretTuffError> {
  const known = kinds.flatMap((kind) => (kind === undefined ? [] : [kind]));
  const first = known[0];
  if (first === undefined) return ok(undefined);

  let joined: Kind = first;
  for (const kind of known) {
    const next = joinKind(joined, kind);
    if (next === undefined) {
      return err(
        typeMismatch(
          source,
          `the cases of match must all have the same type, but one case is ${aKind(kind)} and another is ${aKind(joined)}`,
          "every case yields a value of one type, and this case has another.",
          `make every case the same type, such as 1 and 2, or true and false.`,
        ),
      );
    }

    joined = next;
  }

  return ok(known.slice(1).reduce<Kind | undefined>((result, kind) => joinKinds(result, kind), first));
}

/** The boolean a pattern holds, or undefined when the pattern is not a boolean literal. */
function booleanPattern(pattern: Expr | undefined): boolean | undefined {
  return pattern?.kind === ExprKind.Boolean ? pattern.value : undefined;
}

/**
 * Whether the cases cover every value: a case _, or both true and false. A number case never
 * covers every number, so a match on numbers needs _.
 */
export function coversEveryValue(arms: readonly MatchArm[]): boolean {
  if (arms.some((arm) => arm.pattern === undefined)) return true;

  const booleans = arms.map((arm) => booleanPattern(arm.pattern));
  return booleans.includes(true) && booleans.includes(false);
}

/** The error for a match whose cases do not cover every value. */
export function notCovered(source: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.check,
    echoInput(source),
    `the cases of match do not cover every value`,
    "a match with no catch-all case leaves some value without a case, so the program would have no result for it.",
    `add a case _ => value; as the last case, or cover both true and false.`,
  );
}

/** Whether a typed value equals a case pattern. A case _ matches any value. */
function caseMatches(value: Typed, pattern: Expr | undefined): boolean {
  if (pattern === undefined) return true;
  if (pattern.kind === ExprKind.Boolean) {
    return value.kind === ValueKind.Boolean && value.value === (pattern.value ? 1n : 0n);
  }
  if (pattern.kind !== ExprKind.Literal || value.value !== pattern.value) return false;
  if (pattern.suffix === "") return value.kind !== ValueKind.Boolean;

  return value.kind === literalKind(pattern.suffix);
}

/** Runs a match: the value is evaluated once, and the first case that matches gives the result. */
export function evaluateMatch(
  source: string,
  expr: MatchExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  const scrutinee = evaluateExpr(source, expr.scrutinee, scope);
  if (!scrutinee.ok) return scrutinee;

  const value = scrutinee.value;
  if (!isTyped(value)) {
    return err(
      interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.evaluate,
        echoInput(source),
        `the value of match is ${aKind(value.kind)}, but match needs a number or boolean`,
        "match compares a number or a boolean, and a struct or an array is neither.",
        `match on one element or field of it, such as match (a[0]) { case _ => 1; }.`,
      ),
    );
  }

  const arm = expr.arms.find((candidate) => caseMatches(value, candidate.pattern));
  if (arm === undefined) {
    return err(
      interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.evaluate,
        echoInput(source),
        `no case of match matches the value`,
        "a match must give a result for every value, and no case matched this one.",
        `add a case _ => value; as the last case, so that every value has a case.`,
      ),
    );
  }

  return evaluateExpr(source, arm.value, scope);
}
