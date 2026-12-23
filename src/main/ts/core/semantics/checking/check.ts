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
import { checkReturn } from "../functions/check-return.ts";
import { adoptAssigned, bindInferred } from "./plain-let.ts";
import { recordSized } from "../control/joined.ts";
import { localKind, outProblem, thisKind } from "../functions/this-scope.ts";
import { checkOutFn, fieldWriteProblem } from "./out-fn.ts";
import { checkScoped } from "./scoped.ts";
import { checkIsPattern, checkLetPattern } from "../control/patterns.ts";
import { checkSatisfies } from "../structs/check-satisfies.ts";
import { bindName, checkFn, resolveName, writtenName } from "../functions/functions.ts";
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
import { assignableKinds, aKind, isArrayKind, isRefKind, isScalarKind, isSizedKind, isUnionKind, literalKind, sameKind, ValueKind, type Kind, joinKind, movesOnRead, isText, textKind, type RefKind } from "../types/base/kinds.ts";
import { ARITHMETIC, arithmeticKind, fitKind, intParamArithmetic, operandProblem } from "../types/base/operate.ts";

/** The kind of each name visible at one point. undefined means the kind is not known before running. */
type Kinds = NameKinds;

/** Walks statements in order. Each let adds its name for the statements after it. */
function checkStatements(
  source: string,
  statements: readonly Statement[],
  kinds: Kinds,
): Result<Kinds, InterpretTuffError> {
  let current = kinds;
  for (const stmt of statements) {
    const next = checkStatement(source, stmt, current);
    if (!next.ok) return next;

    current = next.value;
  }

  return ok(current);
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

  const written = writtenName(stmt);
  const found = written === undefined ? undefined : resolveName(source, kinds, written);
  if (found !== undefined && !found.ok) return found;
  if (stmt.kind === StatementKind.Fn) return checkFn(source, stmt, kinds, inferKind, recordSized);
  if (stmt.kind === StatementKind.OutFn) return checkOutFn(source, stmt, kinds, inferKind);
  if (stmt.kind === StatementKind.Satisfies) return checkSatisfies(source, stmt, kinds);
  if (stmt.kind === StatementKind.Block || stmt.kind === StatementKind.Namespace) return checkScoped(source, stmt, kinds, checkStatements);
  if (stmt.kind === StatementKind.For) return checkFor(source, stmt, kinds, inferKind, checkStatements);
  if (stmt.kind === StatementKind.While) {
    const condition = checkCondition(source, stmt.condition, kinds, "while", inferKind);
    if (!condition.ok) return condition;

    const body = checkStatements(source, stmt.body, new Map(kinds));
    if (!body.ok) return body;

    return ok(kinds);
  }
  if (stmt.kind === StatementKind.If) {
    const branches = checkStatementIf(source, stmt, kinds, inferKind, checkStatements);
    if (!branches.ok) return branches;

    return ok(kindsAfterIf(stmt, kinds));
  }

  const fieldProblem = stmt.kind === StatementKind.Assign || stmt.kind === StatementKind.AssignElement ? fieldWriteProblem(source, stmt.name, kinds) : undefined;
  if (fieldProblem !== undefined) return err(fieldProblem);

  if (stmt.kind === StatementKind.AssignElement) {
    const checked = checkAssignElement(source, stmt, kinds, inferKind);
    if (!checked.ok) return checked;

    return ok(kinds);
  }

  if (stmt.kind === StatementKind.Assign) {
    const narrowed = narrowedAssignment(source, stmt.name, kinds);
    if (narrowed !== undefined) return err(narrowed);

    const unmut = unassignable(source, kinds, stmt.name);
    if (unmut !== undefined) return err(unmut);

    const value = inferKind(source, stmt.value, kinds);
    if (!value.ok) return value;

    const target = variableKind(kinds, stmt.name);
    const adopted = adoptAssigned(source, stmt.name, kinds, value.value);
    if (!adopted.ok) return adopted;
    if (adopted.value !== undefined) return ok(new Map(kinds).set(stmt.name, adopted.value));
    if (target !== undefined && isRefKind(target) && value.value !== undefined && !isRefKind(value.value)) {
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
    if (target !== undefined && value.value !== undefined && !assignableKinds(target, value.value)) {
      return err(
        typeMismatch(
          source,
          `${stmt.name} holds ${aKind(target)}, but the new value is ${aKind(value.value)}`,
          "the name holds one type, and the new value has another.",
          assignFix(stmt.name, target, value.value),
        ),
      );
    }

    const lengths = lengthMismatch(source, stmt.name, target, value.value);
    if (lengths !== undefined) return err(lengths);

    return ok(kinds);
  }

  if (stmt.kind === StatementKind.AssignDeref) {
    const checked = checkAssignDeref(source, stmt, kinds, inferKind);
    if (!checked.ok) return checked;

    return ok(kinds);
  }

  const value = checkValueStatement(source, stmt.value, kinds);

  return value.ok ? ok(kinds) : value;
}

/** Checks the value of an expression statement, which may be a call of a fn with no value. */
function checkValueStatement(source: string, expr: Expr, kinds: Kinds): Result<Kind | undefined, InterpretTuffError> {
  if (expr.kind !== ExprKind.Call) return inferKind(source, expr, kinds);

  const call = checkCallExpr(source, expr, kinds, inferKind);
  if (call.ok) recordKind(expr, call.value);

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
  return fit.ok ? ok(kind) : fit;
}

/** The kind of the value an expression gives, or undefined when it is not known before running. Each kind found is recorded. */
function inferKind(
  source: string,
  expr: Expr,
  kinds: Kinds,
): Result<Kind | undefined, InterpretTuffError> {
  const kind = inferExpr(source, expr, kinds);
  if (kind.ok) recordKind(expr, kind.value);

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
    const operand = inferKind(source, expr.operand, kinds);
    if (!operand.ok) return operand;

    const problem = notProblem(source, operand.value);
    return problem === undefined ? ok(ValueKind.Boolean) : err(problem);
  }
  if (expr.kind === ExprKind.Binary) {
    const left = inferKind(source, expr.left, kinds);
    if (!left.ok) return left;

    const right = provenRightKind(source, expr, left.value, kinds, inferKind);
    if (!right.ok) return right;

    if ((expr.op === Operator.Equal || expr.op === Operator.NotEqual) && isText(left.value) && isText(right.value)) return ok(ValueKind.Boolean);

    const compared = checkEquality(source, expr, left.value, right.value, kinds, inferKind);

    if (compared !== undefined) return compared;

    // In arithmetic a plain number takes the sized type of the other operand, as the run gives it too.
    const adopted = arithmeticKind(expr.op, left.value, right.value);
    if (adopted !== undefined) return ok(adopted);

    const parameter = intParamArithmetic(expr.op, left.value, right.value);
    if (parameter !== undefined) return ok(parameter);

    if (left.value !== undefined && right.value !== undefined) {
      const problem = operandProblem(expr.op, left.value, right.value);
      if (problem !== undefined) {
        return err(interpretError(problem.reason, FILES.check, echoInput(source), problem.cause, problem.why, problem.fix));
      }
    }

    if (!ARITHMETIC.has(expr.op)) return ok(ValueKind.Boolean);

    // Both operands have one type when the operation is allowed, so either one gives the result's type.
    return ok(left.value ?? right.value);
  }
  if (expr.kind === ExprKind.Block) {
    const body = inBlock(() => checkStatements(source, expr.statements, new Map(kinds)));
    if (!body.value.ok) return body.value;

    const result = inferKind(source, expr.result, body.value.value);
    if (!result.ok) return result;

    return blockKind(source, expr, body.yields, result.value);
  }

  if (expr.kind === ExprKind.Array) return expr.repeat === undefined ? inferArray(source, expr.elements, kinds, inferKind) : inferRepeat(source, expr, expr.repeat, kinds, inferKind);
  if (expr.kind === ExprKind.Index) return inferIndex(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Is) {
    const operand = inferKind(source, expr.operand, kinds);
    if (!operand.ok) return operand;

    const bound = expr.type.kind === TypeKind.Sized ? boundProblem(source, expr.type) : undefined;
    if (bound !== undefined) return err(bound);

    return ok(ValueKind.Boolean);
  }

  if (expr.kind === ExprKind.Struct) return checkStructExpr(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Field) {
    const target = expr.target.kind === ExprKind.Deref ? inferReached(source, expr.target, kinds, inferKind) : inferKind(source, expr.target, kinds);

    return target.ok ? fieldKind(source, referentOf(target.value), expr.name, kinds) : target;
  }
  if (expr.kind === ExprKind.Call) return checkValueCall(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Match) return checkMatch(source, expr, kinds);
  if (expr.kind === ExprKind.IsPattern) return checkIsPattern(source, expr, kinds, inferKind, FILES.check);

  if (expr.kind === ExprKind.Lambda) return checkLambda(source, expr, kinds, inferKind);

  return checkIf(source, expr, kinds, inferKind);
}

/** The error for a ! of a value that is not a boolean, which the checker refuses before the run, or none for a boolean or an unknown value. */
function notProblem(source: string, value: Kind | undefined): InterpretTuffError | undefined {
  if (value === undefined || value === ValueKind.Boolean) return undefined;
  if (isRefKind(value)) return notBooleanReference(source, value);
  if (isUnionKind(value)) {
    return typeMismatch(
      source,
      `! is used with ${aKind(value)}, where a boolean is required`,
      "a union value may hold any one of its members, so ! cannot know which type to use.",
      "test the value with is inside an if first, such as if (x is Bool) !x else false.",
    );
  }

  return typeMismatch(source, `! is used with ${aKind(value)}, where a boolean is required`, "! inverts a boolean, and this value is not one.", "use ! on a boolean, such as !true or !(1 < 2).");
}

/** The error for a ! on a reference: a reference is not a boolean, so the value must be read with * first. */
function notBooleanReference(source: string, kind: RefKind): InterpretTuffError {
  return misuse(FILES.check, source, `! is used with ${aKind(kind)}, where a boolean is required`, "a ! reads a boolean, and a reference is not one.", "read the value it refers to with *, such as !*r.");
}

/** Checks a struct literal: its fields have their declared kinds, and each refined field takes a value that satisfies it. */
function checkStructExpr(source: string, expr: StructExpr, kinds: Kinds, inferKind: InferKind): Result<Kind, InterpretTuffError> {
  const literal = checkStructLiteral(source, expr, kinds, inferKind);
  if (!literal.ok) return literal;

  const refined = refinedFieldsProblem(source, expr, kinds);
  return refined === undefined ? literal : err(refined);
}

/** Checks a let: its value must have the annotated type, and the name takes that type. */
function checkLet(source: string, stmt: LetStatement, kinds: Kinds): Result<Kinds, InterpretTuffError> {
  const exportProblem = stmt.out === true ? outProblem(source, stmt.name, kinds, false) : undefined;
  if (exportProblem !== undefined) return err(exportProblem);

  // A nested fn cannot see a type parameter of the generic body around it, so an annotation may not name one.
  const outer = stmt.annotation === undefined ? undefined : paramNames(stmt.annotation).find((name) => kinds.has(outerTypeKey(name)));
  if (outer !== undefined) return err(outerTypeLet(source, stmt.name, outer));

  const kind = letValueKind(source, stmt.value, stmt.annotation, kinds, inferKind);
  if (!kind.ok) return kind;
  if (kind.value === ValueKind.Void) return err(voidValue(source, "the value of this let"));
  if (stmt.annotation === undefined) return ok(knownLength(knownValue(bindInferred(kinds, stmt, kind.value), stmt, kind.value, kinds), stmt, kind.value, kinds));

  const declared = kindOfType(stmt.annotation);
  const problem = annotationMismatch(source, declared, kind.value);
  if (problem !== undefined) return err(problem);
  if (kind.value !== undefined && unseenLength(declared, kind.value)) return err(unseenLengthError(source, `the let "${echoInput(stmt.name)}"`, declared));

  const fits = checkLiteralFits(source, stmt.value, stmt.annotation);
  if (!fits.ok) return fits;

  const refined = stmt.annotation.kind === TypeKind.Sized ? refinementProblem(source, stmt.annotation, stmt.value, kinds, "the let") : undefined;
  if (refined !== undefined) return err(refined);

  const bound = bindName(kinds, stmt.name, declared, stmt.out === true, stmt.mutable);
  const withCapture = stmt.captured === true ? bound.set(capturedKey(stmt.name), undefined) : bound;
  // A refined let records its refinement, which a later let may rely on. bindName has cleared any earlier one of the name.
  const annotation = stmt.annotation;
  const recorded = annotation.kind === TypeKind.Sized && annotation.refinement !== undefined ? withCapture.set(refinedKey(stmt.name), { refined: [annotation.refinement] }) : withCapture;
  return ok(knownLength(knownValue(recorded, stmt, declared, kinds), stmt, kind.value, kinds));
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
  const scrutinee = inferKind(source, expr.scrutinee, kinds);
  if (!scrutinee.ok) return scrutinee;

  const problem = matchProblem(source, scrutinee.value, expr.arms);
  if (problem !== undefined) return err(problem);

  const result = checkArms(source, expr.arms, scrutinee.value, kinds, inferKind);
  if (!result.ok) return result;

  const sizedProblem = recordSized(expr, result.value, expr.arms.map((arm) => arm.value), source);
  return sizedProblem === undefined ? result : err(sizedProblem);
}

/** The kind of an expression, or undefined when it is not known before running. The move check uses it. */
export function kindOf(
  source: string,
  expr: Expr,
  kinds: NameKinds,
): Kind | undefined {
  const kind = asQuery(() => inferKind(source, expr, kinds));
  return kind.ok ? kind.value : undefined;
}

/**
 * Checks the program's statements and its value. The program is not a braced block, so a yield in its statements leaves no
 * block, and the checker rejects it, since a braced block is the only place a yield may leave.
 */
function checkProgram(source: string, expr: Expr, kinds: Kinds): Result<Kind | undefined, InterpretTuffError> {
  if (expr.kind !== ExprKind.Block) return inferKind(source, expr, kinds);

  const statements = checkStatements(source, expr.statements, new Map(kinds));
  if (!statements.ok) return statements;

  const result = inferKind(source, expr.result, statements.value);
  if (result.ok) recordKind(expr, result.value);

  return result;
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
    if (!last.ok && (seen === adoptionCount() || adoptionConflicts() !== conflictsBefore)) return last;
  }

  return last;
}
