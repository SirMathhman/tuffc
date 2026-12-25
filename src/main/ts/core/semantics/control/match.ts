import { toCell } from "../state/scope.ts";
import { isFresh } from "../../syntax/base/access.ts";
import { dropCell, invokeDrop } from "../drop/owner.ts";
import { runFn } from "../calls/evaluate-call.ts";
import { isLeaving } from "../types/exit-signals.ts";
import { dropRest } from "./patterns.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, PatternKind, type Expr, type MatchArm, type MatchExpr, type Pattern, type StructType } from "../../syntax/base/ast.ts";
import { Operator } from "../../syntax/base/tokenize.ts";
import { compareText } from "../arrays/text.ts";
import { operatorExpansion } from "../state/struct-equality.ts";
import { sameStruct } from "../../syntax/types/same-type.ts";
import type { Bindings } from "../../syntax/types/instantiate.ts";
import { joinKinds, typeMismatch } from "../arrays/kind-lengths.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import type { Scope } from "../state/scope.ts";
import { bindName } from "../functions/functions.ts";
import { type InferKind, type NameKinds } from "../calls/signature/signature.ts";
import { borrowBound, boundNames, boundValues, matchesPattern, withBound } from "./patterns.ts";
import { aKind, isRefKind, isScalarKind, isStructKind, isText, isUnionKind, literalKind, joinKind, structUnion, ValueKind, type Kind, type StructKind } from "../types/base/kinds.ts";
import { fitKind, isTyped, type Typed, type Value } from "../types/base/operate.ts";
import { eachResult } from "../../diagnostics/result-loops.ts";

/** The values a match can take. */
const MATCHABLE = "a number, boolean, char, text, array, or struct";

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
  // The parser accepts only number, boolean, and char literals as patterns, and a char is a number literal with a suffix.
  if (pattern.kind !== ExprKind.Literal) return ok(undefined);

  if (!isScalarKind(scrutinee) || scrutinee === ValueKind.Boolean || (scrutinee === ValueKind.Char && pattern.suffix === "")) {
    return err(
      typeMismatch(
        source,
        `a case is a number, but the value of match is ${aKind(scrutinee)}`,
        "a number case matches only a number value, and the value of match is not one.",
        scrutinee === ValueKind.Char ? `write the case as a char, such as case 'a'.` : `give match a number value, or write the case as true or false.`,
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

  return fitKind(scrutinee, pattern.value, source).map(() => undefined);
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
  const shaped = arms.some((arm) => arm.shape !== undefined);
  // Text compares by its bytes through any reference, so a reference to text is a value a case can equal.
  if (scrutinee !== undefined && isRefKind(scrutinee) && (shaped || !isText(scrutinee))) {
    return interpretError(
      InterpretTuffReason.ReferenceMisuse,
      FILES.check,
      echoInput(source),
      `the value of match is ${aKind(scrutinee)}, but match needs ${MATCHABLE}`,
      "match compares a value or takes its shape, and a reference is followed only to text.",
      "match on the value it refers to, such as match (*r) { case _ => 1; }.",
    );
  }

  const compared = isText(scrutinee) || (scrutinee !== undefined && isStructKind(scrutinee) && arms.some((arm) => arm.pattern?.kind === ExprKind.Identifier));
  if (scrutinee !== undefined && !isScalarKind(scrutinee) && !shaped && !compared) {
    return typeMismatch(
      source,
      `the value of match is ${aKind(scrutinee)}, but match needs ${MATCHABLE}`,
      "a struct is matched by a case that takes its shape or names a variable, and an array by one that takes its shape.",
      isStructKind(scrutinee)
        ? `match on one field of the struct, such as match (p.x) { case _ => 1; }, or add a case shape such as case { x, y } => 1;.`
        : `match on one element of the array, such as match (a[0]) { case _ => 1; }, or add a case shape such as case [a, b] => 1;.`,
    );
  }

  const earlier: MatchArm[] = [];
  for (const arm of arms) {
    const failed = arm.pattern === undefined ? undefined : patternProblem(source, scrutinee, arm.pattern).match(() => undefined, (error) => error);
    if (failed !== undefined) return failed;

    if (arm.shape !== undefined) {
      const problem = shapeProblem(source, scrutinee, arm);
      if (problem !== undefined) return problem;
      if (earlier.some((covering) => coversShape(covering, arm, scrutinee !== undefined))) return unreachableCase(source);

      earlier.push(arm);
    }
  }

  return coversEveryValue(arms, scrutinee) ? undefined : notCovered(source);
}

/**
 * Whether an earlier shape matches every value a later shape matches, so the later case can
 * never run. Two arrays of one length are the same shape. A struct shape covers a later one whose
 * fields include each of its fields, but only when the matched value's type is known, since
 * another struct could have the same field names.
 */
function coversShape(covering: MatchArm, later: MatchArm, knownStruct: boolean): boolean {
  const earlier = covering.shape;
  const shape = later.shape;
  if (earlier === undefined || shape === undefined) return false;
  if (covering.shape?.named !== undefined || later.shape?.named !== undefined) {
    if (covering.shape?.named === undefined || later.shape?.named === undefined || !sameStruct(covering.shape?.named, later.shape?.named)) return false;
  }
  if (earlier.kind !== shape.kind) return false;
  if (earlier.kind === PatternKind.Array) return earlier.parts.length === shape.parts.length;
  if (!knownStruct && covering.shape?.named === undefined) return false;

  const fields = shape.parts.map((part) => part.field);
  return earlier.parts.every((part) => fields.includes(part.field));
}

/** Whether a case names the struct that a member of a union is. */
function armNames(arm: MatchArm, member: Kind): boolean {
  const named = arm.shape?.named;
  return named !== undefined && isStructKind(member) && sameStruct(member.struct, named);
}

/** Whether a matched kind has the struct a case names: that struct itself, or a union with it as a member. */
function namesMember(scrutinee: Kind, named: StructType): boolean {
  if (isUnionKind(scrutinee)) return scrutinee.members.some((member) => isStructKind(member) && sameStruct(member.struct, named));

  return isStructKind(scrutinee) && sameStruct(scrutinee.struct, named);
}

/** The kind a case's names are bound from: the struct it names, or else the kind of the matched value. */
export function armKind(arm: MatchArm, scrutinee: Kind | undefined): Kind | undefined {
  if (arm.shape?.named === undefined) return scrutinee;

  const kind: StructKind = { struct: arm.shape?.named };
  return kind;
}

/** The error for a case that an earlier case already covers, so it can never run. */
function unreachableCase(source: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.check,
    echoInput(source),
    `a case of match can never run, because an earlier case already matches every value it matches`,
    "the earlier case matches every value this case matches, so this case is never reached.",
    `remove this case, or move it before the case that covers it.`,
  );
}

/**
 * The problem with a case shape, such as [a, b], for the matched value when its kind is known:
 * a shape needs an array or struct, and it must fit that value's type, as a let does.
 */
function shapeProblem(source: string, scrutinee: Kind | undefined, arm: MatchArm): InterpretTuffError | undefined {
  const shape = arm.shape;
  if (shape === undefined || scrutinee === undefined) return undefined;

  const named = shape.named;
  if (named !== undefined && !namesMember(scrutinee, named)) {
    return typeMismatch(
      source,
      isUnionKind(scrutinee)
        ? `the case ${named.name} is not a member of ${aKind(scrutinee)}`
        : `a case names the struct "${named.name}", but the value of match is ${aKind(scrutinee)}`,
      "a case with a struct name matches only a value of that struct, and the value of match is not one.",
      `write the case for the struct the value of match has, or match on a value of "${named.name}".`,
    );
  }
  if (isScalarKind(scrutinee)) {
    return typeMismatch(
      source,
      `a case is an array or struct shape, but the value of match is ${aKind(scrutinee)}`,
      "a shape case matches only an array or struct value, and the value of match is neither.",
      `write a number or boolean case such as 1, or give match an array or struct value.`,
    );
  }

  const bound = boundNames(FILES.check, source, shape, armKind(arm, scrutinee), false);
  return bound.match(() => undefined, (error) => error);
}

/** The names a case shape binds, added to the names of the checked kinds, so the case value can use them. */
function withShape(source: string, shape: Pattern | undefined, scrutinee: Kind | undefined, kinds: NameKinds): Result<NameKinds, InterpretTuffError> {
  if (shape === undefined) return ok(kinds);

  return boundNames(FILES.check, source, shape, scrutinee, false).andThen((bound) => {
    let next: NameKinds = kinds;
    for (const name of bound) next = bindName(next, name.name, name.kind, false, name.mutable);

    return ok(next);
  });
}

/** Whether a case compares the matched value with a variable or a string, as == does. */
export function isComparedCase(pattern: Expr): boolean {
  return pattern.kind === ExprKind.Identifier || pattern.kind === ExprKind.Text;
}

/**
 * The kind of a match's cases, each checked with the names its shape binds. Every case value is
 * checked, since only one runs, and the values must agree in type.
 */
export function checkArms(
  source: string,
  arms: readonly MatchArm[],
  scrutinee: Kind | undefined,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  const parts: (Kind | undefined)[] = [];
  return eachResult(arms, (arm) => {
    return withShape(source, arm.shape, armKind(arm, scrutinee), kinds).andThen((armKinds) => {
      const value = inferKind(source, arm.value, armKinds);
      return value.andThen((valueValue) => {
        parts.push(valueValue);
        return ok(undefined);
      });
    });
  }).andThen(() => armsKind(source, parts));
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
    // Cases that give different structs give their union, which a declared type then checks.
    const next = joinKind(joined, kind) ?? structUnion(joined, kind);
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

  // joinKinds keeps what the cases agree on of their lengths, and it has no union to form.
  if (isUnionKind(joined)) return ok(joined);

  return ok(known.slice(1).reduce<Kind | undefined>((result, kind) => joinKinds(result, kind), first));
}

/** The boolean a pattern holds, or undefined when the pattern is not a boolean literal. */
function booleanPattern(pattern: Expr | undefined): boolean | undefined {
  return pattern?.kind === ExprKind.Boolean ? pattern.value : undefined;
}

/**
 * Whether the cases cover every value: a case _, both true and false, or a shape case on an
 * array or struct, which covers every value of its shape. A number case never covers every
 * number, so a match on numbers needs _.
 */
export function coversEveryValue(arms: readonly MatchArm[], scrutinee: Kind | undefined): boolean {
  if (arms.some((arm) => arm.pattern === undefined && arm.shape === undefined)) return true;
  if (scrutinee !== undefined && isUnionKind(scrutinee)) return scrutinee.members.every((member) => arms.some((arm) => armNames(arm, member)));
  if (scrutinee !== undefined && !isScalarKind(scrutinee) && arms.some((arm) => arm.shape !== undefined)) return true;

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

/**
 * Whether a value matches a case. A shape case matches an array or struct of its shape, a case _
 * matches any value, a literal case matches a typed value equal to its literal, and a case that names a
 * variable or a string matches as == would.
 */
function armMatches(source: string, value: Value, arm: MatchArm, scope: Scope, evaluateExpr: EvaluateExpr): Result<boolean, InterpretTuffError> {
  if (arm.shape !== undefined) return ok(matchesPattern(arm.shape, value, scope.typeArgs));

  const { pattern } = arm;
  if (pattern === undefined) return ok(true);
  if (!isComparedCase(pattern)) return ok(isTyped(value) && caseMatches(value, pattern));

  const expansion = operatorExpansion(arm);
  if (expansion !== undefined) return evaluateExpr(source, expansion, scope).map((same) => isTyped(same) && same.value === 1n);

  return evaluateExpr(source, pattern, scope).andThen((given) => {
    const text = compareText(source, Operator.Equal, value, given);
    if (text !== undefined) return text.map((same) => same.value === 1n);

    return ok(isTyped(value) && isTyped(given) && value.value === given.value);
  });
}

/** The first case from index on that the value matches. A later case is not tried, so it compares nothing. */
function findArm(source: string, value: Value, arms: readonly MatchArm[], index: number, scope: Scope, evaluateExpr: EvaluateExpr): Result<MatchArm | undefined, InterpretTuffError> {
  const arm = arms[index];
  if (arm === undefined) return ok(undefined);

  return armMatches(source, value, arm, scope, evaluateExpr).andThen((matched) => (matched ? ok(arm) : findArm(source, value, arms, index + 1, scope, evaluateExpr)));
}

/** Whether a typed value equals a case pattern. */
function caseMatches(value: Typed, pattern: Expr): boolean {
  if (pattern.kind === ExprKind.Boolean) {
    return value.kind === ValueKind.Boolean && value.value === (pattern.value ? 1n : 0n);
  }
  if (pattern.kind !== ExprKind.Literal || value.value !== pattern.value) return false;
  if (pattern.suffix === "") return value.kind !== ValueKind.Boolean && value.kind !== ValueKind.Char;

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
  return scrutinee.andThen((value) => {
    if (!isTyped(value) && !("elements" in value) && !isText(value.kind)) {
      return err(
        interpretError(
          InterpretTuffReason.TypeMismatch,
          FILES.evaluate,
          echoInput(source),
          `the value of match is ${aKind(value.kind)}, but match needs ${MATCHABLE}`,
          "match compares a value or takes its shape, and a reference is followed only to text.",
          `match on the value it refers to, such as match (*r) { case _ => 1; }.`,
        ),
      );
    }

    return findArm(source, value, expr.arms, 0, scope, evaluateExpr).andThen((arm) => runArm(source, expr, value, arm, scope, evaluateExpr));
  });
}

/** Runs the value of the case that matched, ending what the case does not take of the matched value. */
function runArm(source: string, expr: MatchExpr, value: Value, arm: MatchArm | undefined, scope: Scope, evaluateExpr: EvaluateExpr): Result<Value, InterpretTuffError> {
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

    // The match takes a new value, or one that a shape case moves out of its name, so what no name of the case takes ends here.
    const takes = isFresh(expr.scrutinee) || expr.arms.some((candidate) => candidate.shape !== undefined && candidate.shape.borrowed !== true);
    const { shape } = arm;
    if (shape === undefined) {
      const dropped = takes ? dropCell(source, toCell(value), scope, { evaluateExpr, run: runFn }) : ok(undefined);
      return dropped.andThen(() => evaluateExpr(source, arm.value, scope));
    }

    const owned = takes && shape.borrowed !== true;
    return (shape.borrowed === true ? borrowBound(source, shape, expr.scrutinee, scope, evaluateExpr) : boundValues(source, shape, value)).andThen((bound) => {
      if (!owned) return evaluateExpr(source, arm.value, withBound(scope, bound));

      return dropRest(source, shape, value, scope, evaluateExpr).andThen(() => {
        const inside = withBound(scope, bound, true);
        const result = evaluateExpr(source, arm.value, inside);
        if (result.match(() => false, (error) => !isLeaving(error))) return result;

        // The names of the case end with it, last first, unless the case moved them out. A return out of the case ends them too.
        return eachResult([...bound].reverse(), (name) => {
          const binding = inside.bindings.get(name.name);
          return (binding === undefined ? ok(undefined) : invokeDrop(source, binding, evaluateExpr, runFn)).map(() => undefined);
        }).andThen(() => result);
      });
    });
}
