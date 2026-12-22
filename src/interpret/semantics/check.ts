import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { Operator } from "../syntax/tokenize.ts";
import { checkLiteralFits, kindOfType } from "./types/type-test.ts";
import { armsKind, matchProblem } from "./match.ts";
import { checkCall, checkFn, resolveName, variableKind, writtenName, type NameKinds } from "./functions.ts";
import {
  annotationMismatch,
  assignFix,
  joinKinds,
  lengthMismatch,
  sameLengths,
  typeMismatch,
  withoutLengths,
} from "./arrays/kind-lengths.ts";
import {
  ExprKind,
  StatementKind,
  type AssignElementStatement,
  type Expr,
  type IfExpr,
  type IfStatement,
  type IndexExpr,
  type MatchExpr,
  type Statement,
} from "../syntax/ast.ts";
import {
  aKind,
  fitKind,
  isScalarKind,
  isSizedKind,
  kindName,
  literalKind,
  operandProblem,
  sameKind,
  ValueKind,
  type Kind,
} from "./types/operate.ts";

/** The kind of each name visible at one point. undefined means the kind is not known before running. */
// eslint-disable-next-line functional/type-declaration-immutability -- the map is built fresh at each scope and never mutated after it is built
type Kinds = NameKinds;

const ARITHMETIC: ReadonlySet<Operator> = new Set([
  Operator.Plus,
  Operator.Minus,
  Operator.Times,
  Operator.Divide,
]);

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
  if (stmt.kind === StatementKind.Let) {
    const kind = inferKind(source, stmt.value, kinds);
    if (!kind.ok) return kind;

    if (stmt.annotation === undefined) return ok(new Map(kinds).set(stmt.name, kind.value));

    const declared = kindOfType(stmt.annotation);
    const problem = annotationMismatch(source, declared, kind.value);
    if (problem !== undefined) return err(problem);

    const fits = checkLiteralFits(source, stmt.value, stmt.annotation);
    if (!fits.ok) return fits;

    return ok(new Map(kinds).set(stmt.name, declared));
  }

  const written = writtenName(stmt);
  const found = written === undefined ? undefined : resolveName(source, kinds, written);
  if (found !== undefined && !found.ok) return found;
  if (stmt.kind === StatementKind.Fn) return checkFn(source, stmt, kinds, inferKind);
  if (stmt.kind === StatementKind.LetRef) {
    const indexes = checkIndexKinds(source, stmt.indexes, kinds);
    if (!indexes.ok) return indexes;

    return ok(new Map(kinds).set(stmt.name, undefined));
  }
  if (stmt.kind === StatementKind.Block) {
    const inner = checkStatements(source, stmt.statements, new Map(kinds));
    if (!inner.ok) return inner;

    return ok(kinds);
  }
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

  if (stmt.kind === StatementKind.AssignElement) {
    const checked = checkAssignElement(source, stmt, kinds);
    if (!checked.ok) return checked;

    return ok(kinds);
  }

  if (stmt.kind === StatementKind.Assign) {
    const value = inferKind(source, stmt.value, kinds);
    if (!value.ok) return value;

    const target = variableKind(kinds, stmt.name);
    if (target !== undefined && value.value !== undefined && !sameKind(value.value, target)) {
      return err(
        typeMismatch(
          source,
          `${stmt.name} holds ${aKind(target)}, but the new value is ${aKind(value.value)}`,
          assignFix(stmt.name, target, value.value),
        ),
      );
    }

    const lengths = lengthMismatch(source, stmt.name, target, value.value);
    if (lengths !== undefined) return err(lengths);

    return ok(kinds);
  }

  const value = inferKind(source, stmt.value, kinds);
  if (!value.ok) return value;

  return ok(kinds);
}

/** Checks that each index whose kind is known is a number. */
function checkIndexKinds(
  source: string,
  indexes: readonly Expr[],
  kinds: Kinds,
): Result<undefined, InterpretTuffError> {
  for (const index of indexes) {
    const indexKind = inferKind(source, index, kinds);
    if (!indexKind.ok) return indexKind;
    if (indexKind.value !== undefined && indexKind.value !== ValueKind.Number) {
      return err(
        typeMismatch(
          source,
          `the index is ${aKind(indexKind.value)}, but a number is required`,
          "use a number as the index, such as a[0] or a[i + 1].",
        ),
      );
    }
  }

  return ok(undefined);
}

/**
 * The kind reached by indexing a value of this kind depth times. It stays
 * undefined when the kind is unknown, and it is an error when a level is not an array.
 */
function kindAfter(
  source: string,
  kind: Kind | undefined,
  depth: number,
): Result<Kind | undefined, InterpretTuffError> {
  if (kind === undefined || depth === 0) return ok(kind);
  if (isScalarKind(kind)) {
    return err(
      typeMismatch(
        source,
        `[] needs an array, but the value indexed is ${aKind(kind)}`,
        "index an array, such as let mut a = [1, 2]; a[0] = 3;.",
      ),
    );
  }

  return kindAfter(source, kind.element, depth - 1);
}

/**
 * Checks NAME[index]... = value without running it. Each index must be a
 * number, the name must be an array to that depth, and the value must have the
 * element's kind. Each part is checked only when its kind is known.
 */
function checkAssignElement(
  source: string,
  stmt: AssignElementStatement,
  kinds: Kinds,
): Result<undefined, InterpretTuffError> {
  const indexes = checkIndexKinds(source, stmt.indexes, kinds);
  if (!indexes.ok) return indexes;

  const element = kindAfter(source, variableKind(kinds, stmt.name), stmt.indexes.length);
  if (!element.ok) return element;

  const kind = element.value;
  const value = inferKind(source, stmt.value, kinds);
  if (!value.ok) return value;
  if (kind !== undefined && value.value !== undefined && !sameKind(kind, value.value)) {
    return err(
      typeMismatch(
        source,
        `an element of ${stmt.name} holds ${aKind(kind)}, but the new value is ${aKind(value.value)}`,
        `assign a value of type ${kindName(kind)}, so the element keeps its type.`,
      ),
    );
  }

  const lengths = lengthMismatch(source, `an element of ${stmt.name}`, kind, value.value);
  if (lengths !== undefined) return err(lengths);

  return ok(undefined);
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
  if (expr.kind === ExprKind.Identifier) return resolveName(source, kinds, expr.name);
  if (expr.kind === ExprKind.Deref) {
    const found = resolveName(source, kinds, expr.name);
    return found.ok ? ok(undefined) : found;
  }
  if (expr.kind === ExprKind.Not) {
    const operand = inferKind(source, expr.operand, kinds);
    if (!operand.ok) return operand;

    return ok(ValueKind.Boolean);
  }
  if (expr.kind === ExprKind.Binary) {
    const left = inferKind(source, expr.left, kinds);
    if (!left.ok) return left;

    const right = inferKind(source, expr.right, kinds);
    if (!right.ok) return right;

    if (left.value !== undefined && right.value !== undefined) {
      const problem = operandProblem(expr.op, left.value, right.value);
      if (problem !== undefined) {
        return err(typeMismatch(source, problem.cause, problem.fix));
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

  if (expr.kind === ExprKind.Call) return checkCall(source, expr, kinds, inferKind);
  if (expr.kind === ExprKind.Match) return checkMatch(source, expr, kinds);

  return checkIf(source, expr, kinds);
}

/** The kind of an array literal, from its first element whose kind is known. Known kinds must agree. */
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

  const other = known.find((kind) => !sameKind(element, kind));
  if (other !== undefined) {
    return err(
      typeMismatch(
        source,
        `the elements of an array must all have the same type, but one element is ${aKind(other)} and another is ${aKind(element)}`,
        "make every element the same type, such as [1, 2, 3].",
      ),
    );
  }

  // The element kind keeps its lengths only when every element has the same lengths.
  const uniform = parts.every((part) => part.ok && part.value !== undefined && sameLengths(part.value, element));
  return ok({ element: uniform ? element : withoutLengths(element), length: elements.length });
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
        "use a number as the index, such as a[0] or a[i + 1].",
      ),
    );
  }

  const indexed = target.value;
  if (indexed === undefined) return ok(undefined);
  if (isScalarKind(indexed)) {
    return err(
      typeMismatch(
        source,
        `[] needs an array, but the value indexed is ${aKind(indexed)}`,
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

  const thenPart = checkStatements(source, stmt.thenBranch, new Map(kinds));
  if (!thenPart.ok) return thenPart;

  if (stmt.elseBranch !== undefined) {
    const elsePart = checkStatements(source, stmt.elseBranch, new Map(kinds));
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

  const thenKind = inferKind(source, expr.thenBranch, kinds);
  if (!thenKind.ok) return thenKind;

  const elseKind = inferKind(source, expr.elseBranch, kinds);
  if (!elseKind.ok) return elseKind;

  const thenType = thenKind.value;
  const elseType = elseKind.value;
  if (thenType !== undefined && elseType !== undefined && !sameKind(thenType, elseType)) {
    return err(
      typeMismatch(
        source,
        `the branches of "if" must have the same type, but the then branch is ${aKind(thenType)} and the else branch is ${aKind(elseType)}`,
        `make both branches the same type, such as 2 and 3, or true and false.`,
      ),
    );
  }

  return ok(joinKinds(thenType, elseType));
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

  const parts = expr.arms.map((arm) => inferKind(source, arm.value, kinds));
  for (const part of parts) {
    if (!part.ok) return part;
  }

  return armsKind(source, parts.map((part) => (part.ok ? part.value : undefined)));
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
