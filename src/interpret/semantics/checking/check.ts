import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { Operator } from "../../syntax/tokenize.ts";
import { checkLiteralFits, kindOfType } from "../types/type-test.ts";
import { checkEquality } from "./check-equality.ts";
import { narrowBranch, narrowedAssignment } from "./narrow.ts";
import { voidValue } from "../call-errors.ts";
import { checkCallExpr, checkValueCall } from "./void-call.ts";
import { checkArms, matchProblem } from "../matching/match.ts";
import { recordSized } from "../matching/joined.ts";
import { localKind, outProblem, thisKind } from "../this-scope.ts";
import { checkOutFn, fieldWriteProblem } from "./out-fn.ts";
import { checkScoped } from "./scoped.ts";
import { checkIsPattern, checkLetPattern } from "../matching/patterns.ts";
import { bindName, checkCall, checkFn, resolveName, variableKind, writtenName, type InferKind, type NameKinds } from "../functions.ts";
import {
  annotationMismatch,
  assignFix,
  joinKinds,
  lengthMismatch,
  referentOf,
  sameLengths,
  typeMismatch,
  withoutLengths,
} from "../arrays/kind-lengths.ts";
import { checkAssignElement, checkIndexKinds } from "../structs/check-place.ts";
import { checkStructLiteral, fieldKind } from "../structs/check-struct.ts";
import {
  ExprKind,
  StatementKind,
  TypeKind,
  type ArrayType,
  type Expr,
  type TypeExpr,
  type IfExpr,
  type IfStatement,
  type IndexExpr,
  type LetStatement,
  type MatchExpr,
  type Statement,
} from "../../syntax/ast.ts";
import { aliasAsValue, misuse } from "../scope.ts";
import { checkAssignDeref, inferDeref, inferReached, inferRef } from "./check-ref.ts";
import { compatibleKinds, aKind, isArrayKind, isRefKind, isScalarKind, isSizedKind, isUnionKind, literalKind, sameKind, ValueKind, type Kind, joinKind } from "../types/kinds.ts";
import { ARITHMETIC, arithmeticKind, fitKind, operandProblem } from "../types/operate.ts";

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

  const written = writtenName(stmt);
  const found = written === undefined ? undefined : resolveName(source, kinds, written);
  if (found !== undefined && !found.ok) return found;
  if (stmt.kind === StatementKind.Fn) return checkFn(source, stmt, kinds, inferKind);
  if (stmt.kind === StatementKind.OutFn) return checkOutFn(source, stmt, kinds, inferKind);
  if (stmt.kind === StatementKind.Block || stmt.kind === StatementKind.Namespace) return checkScoped(source, stmt, kinds, checkStatements);
  if (stmt.kind === StatementKind.While) {
    const condition = checkCondition(source, stmt.condition, kinds, "while");
    if (!condition.ok) return condition;

    const body = checkStatements(source, stmt.body, new Map(kinds));
    if (!body.ok) return body;

    return ok(kinds);
  }
  if (stmt.kind === StatementKind.If) {
    const branches = checkStatementIf(source, stmt, kinds);
    if (!branches.ok) return branches;

    return ok(kinds);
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

    const value = inferKind(source, stmt.value, kinds);
    if (!value.ok) return value;

    const target = variableKind(kinds, stmt.name);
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
    if (target !== undefined && value.value !== undefined && !compatibleKinds(target, value.value)) {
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

  const value = stmt.value.kind === ExprKind.Call ? checkCallExpr(source, stmt.value, kinds, inferKind) : inferKind(source, stmt.value, kinds);
  if (!value.ok) return value;

  return ok(kinds);
}

/** The kind of the value an expression gives, or undefined when it is not known before running. */
function inferKind(
  source: string,
  expr: Expr,
  kinds: Kinds,
): Result<Kind | undefined, InterpretTuffError> {
  if (expr.kind === ExprKind.Literal) {
    const kind = literalKind(expr.suffix);
    if (isSizedKind(kind)) {
      const fit = fitKind(kind, expr.value, source);
      if (!fit.ok) return fit;
    }

    return ok(kind);
  }
  if (expr.kind === ExprKind.Boolean) return ok(ValueKind.Boolean);
  if (expr.kind === ExprKind.Void) return ok(ValueKind.Void);
  if (expr.kind === ExprKind.ThisScope) return ok(thisKind(kinds, expr.out === true));
  if (expr.kind === ExprKind.Identifier && expr.local === true) return localKind(source, kinds, expr.name);
  if (expr.kind === ExprKind.Identifier) {
    const found = resolveName(source, kinds, expr.name);
    return !found.ok && expr.alias ? err(aliasAsValue(FILES.check, source, expr.name)) : found;
  }
  if (expr.kind === ExprKind.Deref) return inferDeref(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Ref) return inferRef(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Not) {
    const operand = inferKind(source, expr.operand, kinds);
    if (!operand.ok) return operand;
    if (operand.value !== undefined && isUnionKind(operand.value)) {
      return err(
        typeMismatch(
          source,
          `! is used with ${aKind(operand.value)}, where a boolean is required`,
          "a union value may hold any one of its members, so ! cannot know which type to use.",
          "test the value with is inside an if first, such as if (x is Bool) !x else false.",
        ),
      );
    }

    return ok(ValueKind.Boolean);
  }
  if (expr.kind === ExprKind.Binary) {
    const left = inferKind(source, expr.left, kinds);
    if (!left.ok) return left;

    const right = inferKind(source, expr.right, kinds);
    if (!right.ok) return right;

    const compared = checkEquality(source, expr, left.value, kinds, inferKind);
    if (compared !== undefined) return compared;

    // In arithmetic a plain number takes the sized type of the other operand, as the run gives it too.
    const adopted = arithmeticKind(expr.op, left.value, right.value);
    if (adopted !== undefined) return ok(adopted);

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
    const inner = checkStatements(source, expr.statements, new Map(kinds));
    if (!inner.ok) return inner;

    return inferKind(source, expr.result, inner.value);
  }

  if (expr.kind === ExprKind.Array) return inferArray(source, expr.elements, kinds);
  if (expr.kind === ExprKind.Index) return inferIndex(source, expr, kinds);
  if (expr.kind === ExprKind.Is) {
    const operand = inferKind(source, expr.operand, kinds);
    if (!operand.ok) return operand;

    return ok(ValueKind.Boolean);
  }

  if (expr.kind === ExprKind.Struct) return checkStructLiteral(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Field) {
    const target = expr.target.kind === ExprKind.Deref ? inferReached(source, expr.target, kinds, inferKind) : inferKind(source, expr.target, kinds);

    return target.ok ? fieldKind(source, referentOf(target.value), expr.name) : target;
  }
  if (expr.kind === ExprKind.Call) return checkValueCall(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Match) return checkMatch(source, expr, kinds);
  if (expr.kind === ExprKind.IsPattern) return checkIsPattern(source, expr, kinds, inferKind, FILES.check);

  return checkIf(source, expr, kinds);
}

/** Checks a let: its value must have the annotated type, and the name takes that type. */
function checkLet(source: string, stmt: LetStatement, kinds: Kinds): Result<Kinds, InterpretTuffError> {
  const exportProblem = stmt.out === true ? outProblem(source, stmt.name, kinds, false) : undefined;
  if (exportProblem !== undefined) return err(exportProblem);

  const kind = letValueKind(source, stmt.value, stmt.annotation, kinds);
  if (!kind.ok) return kind;
  if (kind.value === ValueKind.Void) return err(voidValue(source, "the value of this let"));
  if (stmt.annotation === undefined) return ok(bindName(kinds, stmt.name, kind.value, stmt.out === true, stmt.mutable));

  const declared = kindOfType(stmt.annotation);
  const problem = annotationMismatch(source, declared, kind.value);
  if (problem !== undefined) return err(problem);

  const fits = checkLiteralFits(source, stmt.value, stmt.annotation);
  if (!fits.ok) return fits;

  return ok(bindName(kinds, stmt.name, declared, stmt.out === true, stmt.mutable));
}

/** The kind of a let's value. An array literal under an array annotation is checked element by element. */
function letValueKind(source: string, value: Expr, annotation: TypeExpr | undefined, kinds: Kinds): Result<Kind | undefined, InterpretTuffError> {
  if (annotation?.kind === TypeKind.Array && value.kind === ExprKind.Array) return checkAnnotatedArray(source, value.elements, annotation, kinds);

  return inferKind(source, value, kinds);
}

/**
 * Checks an array literal under an array annotation, element by element, as evaluateAnnotatedArray
 * runs it. The result is the kind of the literal, with the annotated element type and its length.
 */
function checkAnnotatedArray(source: string, elements: readonly Expr[], type: ArrayType, kinds: Kinds): Result<Kind, InterpretTuffError> {
  const element = kindOfType(type.element);
  for (const part of elements) {
    const kind = part.kind === ExprKind.Array && type.element.kind === TypeKind.Array
      ? checkAnnotatedArray(source, part.elements, type.element, kinds)
      : inferKind(source, part, kinds);
    if (!kind.ok) return kind;

    const problem = kind.value === undefined ? undefined : annotationMismatch(source, element, kind.value);
    if (problem !== undefined) return err(problem);
  }

  return ok({ element, length: elements.length });
}

function inferArray(
  source: string,
  elements: readonly Expr[],
  kinds: Kinds,
): Result<Kind | undefined, InterpretTuffError> {
  const parts = elements.map((expr) => inferKind(source, expr, kinds));
  for (const part of parts) {
    if (!part.ok) return part;
  }

  const known = parts.flatMap((part) => (part.ok && part.value !== undefined ? [part.value] : []));
  const element = known[0];
  if (element === undefined) return ok(undefined);

  let joined: Kind = element;
  for (const kind of known) {
    const next = joinKind(joined, kind);
    if (next === undefined) {
      return err(
        typeMismatch(
          source,
          `the elements of an array must all have the same type, but one element is ${aKind(kind)} and another is ${aKind(joined)}`,
          "an array holds elements of one type, and this element has another.",
          "make every element the same type, such as [1, 2, 3].",
        ),
      );
    }

    joined = next;
  }

  // The element kind keeps its lengths only when every element has the same lengths.
  const uniform = parts.every((part) => part.ok && part.value !== undefined && sameLengths(part.value, element));
  return ok({ element: uniform ? joined : withoutLengths(joined), length: elements.length });
}

/** The kind of target[index]: the element kind of an array, when the array's kind is known. */
function inferIndex(
  source: string,
  expr: IndexExpr,
  kinds: Kinds,
): Result<Kind | undefined, InterpretTuffError> {
  const target = inferKind(source, expr.target, kinds);
  if (!target.ok) return target;

  const index = inferKind(source, expr.index, kinds);
  if (!index.ok) return index;
  if (index.value !== undefined && index.value !== ValueKind.Number) {
    return err(
      typeMismatch(
        source,
        `the index is ${aKind(index.value)}, but a number is required`,
        "the index selects an element by its position, and a position is a number.",
        "use a number as the index, such as a[0] or a[i + 1].",
      ),
    );
  }

  const indexed = referentOf(target.value);
  if (indexed === undefined) return ok(undefined);
  if (!isArrayKind(indexed)) {
    return err(
      typeMismatch(
        source,
        `[] needs an array, but the value indexed is ${aKind(indexed)}`,
        "only an array can be indexed, and this value is not one.",
        "index an array, such as let a = [1, 2]; a[0].",
      ),
    );
  }

  return ok(indexed.element);
}

/** Checks the condition of an if. It must be a boolean when its kind is known before running. */
function checkCondition(
  source: string,
  condition: Expr,
  kinds: Kinds,
  keyword: string,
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
function checkStatementIf(
  source: string,
  stmt: IfStatement,
  kinds: Kinds,
): Result<undefined, InterpretTuffError> {
  const condition = checkCondition(source, stmt.condition, kinds, "if");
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
 * Checks an if-expression without running it. Both branches are checked, since
 * only one of them runs. The branches must have the same kind when both are known.
 */
function checkIf(
  source: string,
  expr: IfExpr,
  kinds: Kinds,
): Result<Kind | undefined, InterpretTuffError> {
  const condition = checkCondition(source, expr.condition, kinds, "if");
  if (!condition.ok) return condition;

  const thenKind = inferKind(source, expr.thenBranch, narrowBranch(kinds, expr.condition, true));
  if (!thenKind.ok) return thenKind;

  const elseKind = inferKind(source, expr.elseBranch, narrowBranch(kinds, expr.condition, false));
  if (!elseKind.ok) return elseKind;

  const thenType = thenKind.value;
  const elseType = elseKind.value;
  if (thenType !== undefined && elseType !== undefined && joinKind(thenType, elseType) === undefined) {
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
  const kind = inferKind(source, expr, kinds);
  return kind.ok ? kind.value : undefined;
}

/** Checks a whole program before it runs: operand, condition, and assignment kinds in every branch. */
export function check(
  source: string,
  expr: Expr,
): Result<undefined, InterpretTuffError> {
  const result = inferKind(source, expr, new Map());
  if (!result.ok) return result;

  return ok(undefined);
}
