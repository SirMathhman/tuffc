import { intoProblem } from "../types/type-test.ts";
import type { LiteralExpr } from "../../syntax/base/ast.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { Operator } from "../../syntax/base/tokenize.ts";
import { checkLiteralFits, kindOfType } from "../types/type-test.ts";
import { hasRefinedParam, refinedFieldsProblem, refinedFnValue, refinementProblem } from "../calls/refinement/problem.ts";
import { recordPlain } from "../calls/refinement/range.ts";
import { notProblem } from "./values/check-not.ts";
import { knownLength } from "../calls/refinement/lengths.ts";
import { provenRightKind } from "../calls/refinement/bounds.ts";
import { knownValue } from "../calls/refinement/range.ts";
import { boundProblem } from "../types/refinement/refinement.ts";
import { mutableKey, outerTypeKey, refinedKey } from "../calls/signature/name-keys.ts";
import { paramNames } from "../../syntax/types/same-type.ts";
import { checkEquality } from "./check-equality.ts";
import { narrowedAssignment } from "./narrow.ts";
import { outerTypeLet, voidValue } from "../calls/call-errors.ts";
import { unseenLength, unseenLengthError } from "../arrays/kind-lengths.ts";
import { checkCallExpr, checkValueCall } from "./void-call.ts";
import { checkArms, matchProblem } from "../control/match.ts";
import { checkCondition, checkIf, checkStatementIf, kindsAfterIf } from "./check-if.ts";
import { checkFor } from "./check-for.ts";
import { adoptionConflicts, adoptionCount } from "../state/adoption.ts";
import { asQuery, recordKind, recordingInto, type TypeTable } from "../state/query.ts";
import { blockKind, checkYield, inBlock } from "../control/check-yield.ts";
import { checkReturn, checkLoopExit, inLoop, outsideLoop } from "../functions/check-return.ts";
import { adoptAssigned, bindInferred } from "./plain-let.ts";
import { recordSized } from "../control/joined.ts";
import { localKind, outProblem, thisKind } from "../functions/this-scope.ts";
import { methodValueProblem } from "../functions/module-calls.ts";
import { checkOutFn, declareMethodsAhead, fieldWriteProblem } from "./out-fn.ts";
import { checkScoped } from "./scoped.ts";
import { checkIsPattern, checkLetPattern } from "../control/patterns.ts";
import { checkSatisfies } from "../structs/check-satisfies.ts";
import { bindName, checkFn, declareAhead, resolveName, writtenName } from "../functions/functions.ts";
import { capturedKey } from "../calls/signature/name-keys.ts";
import { isSignature, signatureKey, variableKind } from "../calls/signature/signature.ts";
import { checkCall, fnValueKind } from "../calls/check-call.ts";
import { genericFnValue } from "../calls/call-errors.ts";
import { checkLambda } from "../functions/check-lambda.ts";
import { type InferKind, type NameKinds } from "../calls/signature/signature.ts";
import {
  annotationMismatch,
  assignFix,
  lengthMismatch,
  referentOf,
  sameLengths,
  typeMismatch,
  withoutLengths,
} from "../arrays/kind-lengths.ts";
import { inferArray, inferIndex, inferRepeat, letValueKind } from "./values/check-array.ts";
import { checkAssignElement, checkIndexKinds } from "../structs/check-place.ts";
import { checkStructLiteral, fieldKind } from "../structs/check-struct.ts";
import {
  ExprKind,
  StatementKind,
  TypeKind,
  type ArrayType,
  type ArrayExpr,
  type HostExpr,
  type VoidExpr,
  type RepeatCount,
  type Expr,
  type TypeExpr,
  type IdentifierExpr,
  type IndexExpr,
  type LetStatement,
  type MatchExpr,
  type StructExpr,
  type Statement,
} from "../../syntax/base/ast.ts";
import { aliasAsValue, immutableName, misuse, unknownName } from "../state/scope.ts";
import { checkAssignDeref, inferDeref, inferReached, inferRef } from "./check-ref.ts";
import { inferContractObject } from "../structs/check-contract-object.ts";
import { assignableKinds, compatibleKinds, aKind, isArrayKind, isRefKind, isScalarKind, isSizedKind, isUnionKind, literalKind, sameKind, ValueKind, type Kind, joinKind, movesOnRead, isText, textKind } from "../types/base/kinds.ts";
import { ARITHMETIC, arithmeticKind, fitKind, intParamArithmetic, operandProblem } from "../types/base/operate.ts";
import { eachResult } from "../../diagnostics/result-loops.ts";

/** The kind of each name visible at one point. undefined means the kind is not known before running. */
type Kinds = NameKinds;

/** Walks statements in order. Each let adds its name for the statements after it. */
function checkStatements(
  source: string,
  statements: readonly Statement[],
  kinds: Kinds,
): Result<Kinds, InterpretTuffError> {
  let current = kinds;
  return eachResult(statements.entries(), ([index, stmt]) => {
    current = declareAhead(statements, index, current);
    current = declareMethodsAhead(stmt, current);
    return checkStatement(source, stmt, current).andThen((next) => {
      current = next;
      return ok(undefined);
    });
  }).map(() => current);
}

/** Checks one statement and returns the kinds the statements after it see. */
function checkStatement(
  source: string,
  stmt: Statement,
  kinds: Kinds,
): Result<Kinds, InterpretTuffError> {
  if (stmt.kind === StatementKind.Let) return checkLet(source, stmt, kinds);
  if (stmt.kind === StatementKind.LetPattern) return checkLetPattern(source, stmt, kinds, inferKind, FILES.check);

  if (stmt.kind === StatementKind.Yield) return checkYield(source, stmt, kinds, inferKind);
  if (stmt.kind === StatementKind.Return) return checkReturn(source, stmt, kinds, inferKind);
  if (stmt.kind === StatementKind.Break || stmt.kind === StatementKind.Continue) return checkLoopExit(source, stmt.kind, kinds);

  const written = writtenName(stmt);
  const unresolved = written === undefined ? undefined : resolveName(source, kinds, written).match(() => undefined, (error) => error);
  if (unresolved !== undefined) return err(unresolved);
  if (stmt.kind === StatementKind.Fn) return checkFn(source, stmt, kinds, inferKind, recordSized);
  if (stmt.kind === StatementKind.OutFn) return checkOutFn(source, stmt, kinds, inferKind);
  if (stmt.kind === StatementKind.Satisfies) return checkSatisfies(source, stmt, kinds);
  if (stmt.kind === StatementKind.Block || stmt.kind === StatementKind.Namespace) return checkScoped(source, stmt, kinds, checkStatements);
  if (stmt.kind === StatementKind.For) return checkFor(source, stmt, kinds, inferKind, checkStatements);
  if (stmt.kind === StatementKind.While) {
    return checkCondition(source, stmt.condition, outsideLoop(kinds), "while", inferKind).andThen(() => checkStatements(source, stmt.body, inLoop(kinds)).map(() => kinds));
  }
  if (stmt.kind === StatementKind.If) {
    return checkStatementIf(source, stmt, kinds, inferKind, checkStatements).map(() => kindsAfterIf(stmt, kinds));
  }

  const fieldProblem = stmt.kind === StatementKind.Assign || stmt.kind === StatementKind.AssignElement ? fieldWriteProblem(source, stmt.name, kinds) : undefined;
  if (fieldProblem !== undefined) return err(fieldProblem);

  if (stmt.kind === StatementKind.AssignElement) {
    return checkAssignElement(source, stmt, kinds, inferKind).map(() => kinds);
  }

  if (stmt.kind === StatementKind.Assign) {
    const narrowed = narrowedAssignment(source, stmt.name, kinds);
    if (narrowed !== undefined) return err(narrowed);

    const unmut = unassignable(source, kinds, stmt.name);
    if (unmut !== undefined) return err(unmut);

    const value = inferKind(source, stmt.value, kinds);
    return value.andThen((valueValue) => {
      const target = variableKind(kinds, stmt.name);
      return adoptAssigned(source, stmt.name, kinds, valueValue).andThen((adopted) => {
        if (adopted !== undefined) return ok(new Map(kinds).set(stmt.name, adopted));
        if (target !== undefined && isRefKind(target) && valueValue !== undefined && !isRefKind(valueValue)) {
          return err(
            misuse(
              FILES.check,
              source,
              `"${echoInput(stmt.name)}" is a reference, so only another reference can be assigned to it`,
              "a reference is a place of its own, and a value assigned to the name would replace the reference, not the value it points to.",
              `write through it with *${echoInput(stmt.name)} = ...; instead, or assign a reference such as &x.`,
            ),
          );
        }

        const taken = intoProblem(source, stmt.value, target, valueValue, assignableKinds, () =>
          target === undefined || valueValue === undefined
            ? undefined
            : typeMismatch(source, `${stmt.name} holds ${aKind(target)}, but the new value is ${aKind(valueValue)}`, "the name holds one type, and the new value has another.", assignFix(stmt.name, target, valueValue)),
        );
        if (taken !== undefined) return err(taken);

        const problem = lengthMismatch(source, stmt.name, target, valueValue);
        if (problem !== undefined) return err(problem);

        return ok(kinds);
      });
    });
  }

  if (stmt.kind === StatementKind.AssignDeref) {
    return checkAssignDeref(source, stmt, kinds, inferKind).map(() => kinds);
  }

  const value = checkValueStatement(source, stmt.value, kinds);

  return value.map(() => kinds);
}

/** Checks the value of an expression statement, which may be a call of a fn with no value. */
function checkValueStatement(source: string, expr: Expr, kinds: Kinds): Result<Kind | undefined, InterpretTuffError> {
  if (expr.kind !== ExprKind.Call) return inferKind(source, expr, kinds);

  const call = checkCallExpr(source, expr, kinds, inferKind);
  call.ifPresent((callValue) => {
    recordKind(expr, callValue);
  });

  return call;
}

/**
 * The error for an assignment to a name that no binding holds, or to a name bound by let without mut. A reference is written
 * through its name by the reference check, so a name that holds a reference is not rejected here.
 */
function unassignable(source: string, kinds: Kinds, name: string): InterpretTuffError | undefined {
  if (!kinds.has(name)) return unknownName(FILES.check, source, name);

  const bound = variableKind(kinds, name);
  if (kinds.has(mutableKey(name)) || (bound !== undefined && isRefKind(bound))) return undefined;

  return immutableName(FILES.check, source, name);
}

/** The kind of a name used as a value. A declared fn used as a value has the kind of its signature. */
function inferName(source: string, expr: IdentifierExpr, kinds: Kinds): Result<Kind | undefined, InterpretTuffError> {
  // A fn with a refined parameter is not a value: a call through the value would not check its argument.
  const signature = kinds.get(signatureKey(expr.name));
  if (isSignature(signature) && !kinds.has(expr.name) && hasRefinedParam(signature)) return err(refinedFnValue(source, expr.name));

  const untracked = methodValueProblem(source, expr.name, kinds);
  if (untracked !== undefined) return err(untracked);

  const declared = fnValueKind(kinds, expr.name);
  if (declared !== undefined) return ok(declared);

  if (isSignature(signature) && (signature.typeParams.length > 0 || signature.receiver)) return err(genericFnValue(source, expr.name));

  // A name that no binding holds is an error, since a branch that never runs is still checked.
  if (!kinds.has(expr.name)) return err(expr.alias ? aliasAsValue(FILES.check, source, expr.name) : unknownName(FILES.check, source, expr.name));

  return resolveName(source, kinds, expr.name);
}

/** The kind of an expression that states its own: Void, or a host call, which gives its declared return type. */
function statedKind(expr: VoidExpr | HostExpr): Kind {
  return expr.kind === ExprKind.Host ? kindOfType(expr.returnType) : ValueKind.Void;
}

/** The kind of a number or char literal, which must fit a sized type it names. */
function literalExprKind(source: string, expr: LiteralExpr): Result<Kind, InterpretTuffError> {
  const kind = literalKind(expr.suffix);
  if (!isSizedKind(kind)) return ok(kind);

  const fit = fitKind(kind, expr.value, source);
  return fit.map(() => kind);
}

/** The kind of the value an expression gives, or undefined when it is not known before running. Each kind found is recorded. */
function inferKind(
  source: string,
  expr: Expr,
  kinds: Kinds,
): Result<Kind | undefined, InterpretTuffError> {
  const kind = inferExpr(source, expr, kinds);
  kind.ifPresent((kindValue) => {
    recordKind(expr, kindValue);
    recordPlain(expr, kindValue, kinds);
  });

  return kind;
}

function inferExpr(
  source: string,
  expr: Expr,
  kinds: Kinds,
): Result<Kind | undefined, InterpretTuffError> {
  if (expr.kind === ExprKind.Literal) return literalExprKind(source, expr);
  if (expr.kind === ExprKind.Boolean) return ok(ValueKind.Boolean);
  if (expr.kind === ExprKind.Text) return ok(textKind(expr.bytes.length));
  if (expr.kind === ExprKind.Void || expr.kind === ExprKind.Host) return ok(statedKind(expr));
  if (expr.kind === ExprKind.ThisScope) return ok(thisKind(kinds, expr.out === true));
  if (expr.kind === ExprKind.Identifier && expr.local === true) return localKind(source, kinds, expr.name);
  if (expr.kind === ExprKind.Identifier) return inferName(source, expr, kinds);
  if (expr.kind === ExprKind.Deref) return inferDeref(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Ref) return inferRef(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.ContractObject) return inferContractObject(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Not) {
    return inferKind(source, expr.operand, kinds).andThen((operand) => {
      const problem = notProblem(source, operand);
      return problem === undefined ? ok(ValueKind.Boolean) : err(problem);
    });
  }
  if (expr.kind === ExprKind.Binary) {
    return inferKind(source, expr.left, kinds).andThen((left) => {
      return provenRightKind(source, expr, left, kinds, inferKind).andThen((right) => {
        if ((expr.op === Operator.Equal || expr.op === Operator.NotEqual) && isText(left) && isText(right)) return ok(ValueKind.Boolean);

        const compared = checkEquality(source, expr, left, right, kinds, inferKind);

        if (compared !== undefined) return compared;

        // In arithmetic a plain number takes the sized type of the other operand, as the run gives it too.
        const adopted = arithmeticKind(expr.op, left, right);
        if (adopted !== undefined) return ok(adopted);

        const parameter = intParamArithmetic(expr.op, left, right);
        if (parameter !== undefined) return ok(parameter);

        if (left !== undefined && right !== undefined) {
          const problem = operandProblem(expr.op, left, right);
          if (problem !== undefined) {
            return err(interpretError(problem.reason, FILES.check, echoInput(source), problem.cause, problem.why, problem.fix));
          }
        }

        if (!ARITHMETIC.has(expr.op)) return ok(ValueKind.Boolean);

        // Both operands have one type when the operation is allowed, so either one gives the result's type.
        return ok(left ?? right);
      });
    });
  }
  if (expr.kind === ExprKind.Block) {
    const body = inBlock(() => checkStatements(source, expr.statements, new Map(kinds)));
    return body.value.andThen((valueValue) => inferKind(source, expr.result, valueValue).andThen((result) => blockKind(source, expr, body.yields, result)));
  }

  if (expr.kind === ExprKind.Array) return expr.repeat === undefined ? inferArray(source, expr.elements, kinds, inferKind) : inferRepeat(source, expr, expr.repeat, kinds, inferKind);
  if (expr.kind === ExprKind.Index) return inferIndex(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Is) {
    return inferKind(source, expr.operand, kinds).andThen(() => {
      const bound = expr.type.kind === TypeKind.Sized ? boundProblem(source, expr.type) : undefined;
      if (bound !== undefined) return err(bound);

      return ok(ValueKind.Boolean);
    });
  }

  if (expr.kind === ExprKind.Struct) return checkStructExpr(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Field) {
    const target = expr.target.kind === ExprKind.Deref ? inferReached(source, expr.target, kinds, inferKind) : inferKind(source, expr.target, kinds);

    return target.andThen((targetValue) => fieldKind(source, referentOf(targetValue), expr.name, kinds));
  }
  if (expr.kind === ExprKind.Call) return checkValueCall(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Match) return checkMatch(source, expr, kinds);
  if (expr.kind === ExprKind.IsPattern) return checkIsPattern(source, expr, kinds, inferKind, FILES.check);

  if (expr.kind === ExprKind.Lambda) return checkLambda(source, expr, kinds, inferKind);

  return checkIf(source, expr, kinds, inferKind);
}

/** Checks a struct literal: its fields have their declared kinds, and each refined field takes a value that satisfies it. */
function checkStructExpr(source: string, expr: StructExpr, kinds: Kinds, inferKind: InferKind): Result<Kind, InterpretTuffError> {
  const literal = checkStructLiteral(source, expr, kinds, inferKind);
  return literal.andThen(() => {
    const refined = refinedFieldsProblem(source, expr, kinds);
    return refined === undefined ? literal : err(refined);
  });
}

/** Checks a let: its value must have the annotated type, and the name takes that type. */
function checkLet(source: string, stmt: LetStatement, kinds: Kinds): Result<Kinds, InterpretTuffError> {
  const exportProblem = stmt.out === true ? outProblem(source, stmt.name, kinds, false) : undefined;
  if (exportProblem !== undefined) return err(exportProblem);

  // A nested fn cannot see a type parameter of the generic body around it, so an annotation may not name one.
  const outer = stmt.annotation === undefined ? undefined : paramNames(stmt.annotation).find((name) => kinds.has(outerTypeKey(name)));
  if (outer !== undefined) return err(outerTypeLet(source, stmt.name, outer));

  const { annotation } = stmt;
  const kind = letValueKind(source, stmt.value, annotation, kinds, inferKind);
  return kind.andThen((kindValue) => {
    if (kindValue === ValueKind.Void) return err(voidValue(source, "the value of this let"));
    if (annotation === undefined) return ok(knownLength(knownValue(bindInferred(kinds, stmt, kindValue), stmt, kindValue, kinds), stmt, kindValue, kinds));

    const declared = kindOfType(annotation);
    const problem = intoProblem(source, stmt.value, declared, kindValue, compatibleKinds, () => annotationMismatch(source, declared, kindValue));
    if (problem !== undefined) return err(problem);
    if (kindValue !== undefined && unseenLength(declared, kindValue)) return err(unseenLengthError(source, `the let "${echoInput(stmt.name)}"`, declared));

    return checkLiteralFits(source, stmt.value, annotation).andThen(() => {
      const refined = annotation.kind === TypeKind.Sized ? refinementProblem(source, annotation, stmt.value, kinds, "the let") : undefined;
      if (refined !== undefined) return err(refined);

      const bound = bindName(kinds, stmt.name, declared, stmt.out === true, stmt.mutable);
      const withCapture = stmt.captured === true ? bound.set(capturedKey(stmt.name), undefined) : bound;
      // A refined let records its refinement, which a later let may rely on. bindName has cleared any earlier one of the name.
      const recorded = annotation.kind === TypeKind.Sized && annotation.refinement !== undefined ? withCapture.set(refinedKey(stmt.name), { refined: [annotation.refinement] }) : withCapture;
      return ok(knownLength(knownValue(recorded, stmt, declared, kinds), stmt, kindValue, kinds));
    });
  });
}

/**
 * Checks a match without running it. Every case is checked, since only one runs. The matched
 * value must be a number or boolean, each case must fit it, the cases must cover every value,
 * and the values of the cases must agree in type.
 */
function checkMatch(
  source: string,
  expr: MatchExpr,
  kinds: Kinds,
): Result<Kind | undefined, InterpretTuffError> {
  return inferKind(source, expr.scrutinee, kinds).andThen((scrutinee) => {
    const problem = matchProblem(source, scrutinee, expr.arms);
    if (problem !== undefined) return err(problem);

    const result = checkArms(source, expr.arms, scrutinee, kinds, inferKind);
    return result.andThen((resultValue) => {
      const sizedProblem = recordSized(expr, resultValue, expr.arms.map((arm) => arm.value), source);
      return sizedProblem === undefined ? result : err(sizedProblem);
    });
  });
}

/**
 * The kind of an expression, or undefined when it is not known before running. The move check uses it. The check has accepted
 * the expression, so a query of it that fails is a bug, which is reported: a missing kind would turn move checks off.
 */
export function kindOf(
  source: string,
  expr: Expr,
  kinds: NameKinds,
): Result<Kind | undefined, InterpretTuffError> {
  return asQuery(() => inferKind(source, expr, kinds)).match<Result<Kind | undefined, InterpretTuffError>>(
    (kind) => ok(kind),
    (error) => err(interpretError(InterpretTuffReason.InternalError, FILES.check, echoInput(source), `the borrow check could not find the kind of an expression that the check accepted, since ${error.cause}`, "the borrow check reads a kind by checking the expression again, and without it moves cannot be checked.", "report the source as a bug in tuffc.")),
  );
}

/**
 * Checks the program's statements and its value. The program is not a braced block, so a yield in its statements leaves no
 * block, and the checker rejects it, since a braced block is the only place a yield may leave.
 */
function checkProgram(source: string, expr: Expr, kinds: Kinds): Result<Kind | undefined, InterpretTuffError> {
  if (expr.kind !== ExprKind.Block) return inferKind(source, expr, kinds);

  return checkStatements(source, expr.statements, new Map(kinds)).andThen((statements) => {
    const result = inferKind(source, expr.result, statements);
    result.ifPresent((resultValue) => {
      recordKind(expr, resultValue);
    });

    return result;
  });
}

/** Checks a whole program before it runs: operand, condition, and assignment kinds in every branch. */
export function check(
  source: string,
  expr: Expr,
  initial: NameKinds = new Map(),
  types: TypeTable = new Map(),
): Result<Kind | undefined, InterpretTuffError> {
  return recordingInto(types, () => checkPasses(source, expr, initial));
}

/** Checks the program again until no pass changes what a let holds, and gives the kind of the program's value. */
function checkPasses(source: string, expr: Expr, initial: NameKinds): Result<Kind | undefined, InterpretTuffError> {
  // A let learns its sized type from the assignments that come after it, in any branch or body. Each pass may record more
  // lets, so the program is checked again until a pass records none, and then every let has its final kind. A pass that fails
  // after recording a let may fail only because the let had no type yet, so its error is reported only when nothing was recorded.
  // A conflict between two sized types is an error in every pass, so it is reported at once.
  let seen = -1;
  let last: Result<Kind | undefined, InterpretTuffError> = ok(undefined);
  while (seen !== adoptionCount()) {
    seen = adoptionCount();
    const conflictsBefore = adoptionConflicts();
    last = checkProgram(source, expr, initial);
    if (last.isErr() && (seen === adoptionCount() || adoptionConflicts() !== conflictsBefore)) return last;
  }

  return last;
}
