import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { Operator } from "../syntax/tokenize.ts";
import {
  ExprKind,
  StatementKind,
  type Expr,
  type IfExpr,
  type IfStatement,
  type Statement,
} from "../syntax/ast.ts";
import { ValueKind, operandProblem } from "./operate.ts";

/** The kind of each name visible at one point. undefined means the kind is not known before running. */
// eslint-disable-next-line functional/type-declaration-immutability -- the map is built fresh at each scope and never mutated after it is built
type Kinds = ReadonlyMap<string, ValueKind | undefined>;

const ARITHMETIC: ReadonlySet<Operator> = new Set([
  Operator.Plus,
  Operator.Minus,
  Operator.Times,
  Operator.Divide,
]);

function typeMismatch(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    cause,
    fix,
  );
}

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

    return ok(new Map(kinds).set(stmt.name, kind.value));
  }
  if (stmt.kind === StatementKind.LetRef) {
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

  if (stmt.kind === StatementKind.Assign) {
    const value = inferKind(source, stmt.value, kinds);
    if (!value.ok) return value;

    const target = kinds.get(stmt.name);
    if (target !== undefined && value.value !== undefined && value.value !== target) {
      return err(
        typeMismatch(
          source,
          `${stmt.name} holds a ${target}, but the new value is a ${value.value}`,
          `assign a value of type ${target}, or declare a new name with let.`,
        ),
      );
    }

    return ok(kinds);
  }

  const value = inferKind(source, stmt.value, kinds);
  if (!value.ok) return value;

  return ok(kinds);
}

/** The kind of the value an expression gives, or undefined when it is not known before running. */
function inferKind(
  source: string,
  expr: Expr,
  kinds: Kinds,
): Result<ValueKind | undefined, InterpretTuffError> {
  if (expr.kind === ExprKind.Literal) return ok(ValueKind.Number);
  if (expr.kind === ExprKind.Boolean) return ok(ValueKind.Boolean);
  if (expr.kind === ExprKind.Identifier) return ok(kinds.get(expr.name));
  if (expr.kind === ExprKind.Deref) return ok(undefined);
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

    return ok(ARITHMETIC.has(expr.op) ? ValueKind.Number : ValueKind.Boolean);
  }
  if (expr.kind === ExprKind.Block) {
    const inner = checkStatements(source, expr.statements, new Map(kinds));
    if (!inner.ok) return inner;

    return inferKind(source, expr.result, inner.value);
  }

  return checkIf(source, expr, kinds);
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
        `the condition of "${keyword}" is a ${kind.value}, but a boolean is required`,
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
): Result<ValueKind | undefined, InterpretTuffError> {
  const condition = checkCondition(source, expr.condition, kinds, "if");
  if (!condition.ok) return condition;

  const thenKind = inferKind(source, expr.thenBranch, kinds);
  if (!thenKind.ok) return thenKind;

  const elseKind = inferKind(source, expr.elseBranch, kinds);
  if (!elseKind.ok) return elseKind;

  const thenType = thenKind.value;
  const elseType = elseKind.value;
  if (thenType !== undefined && elseType !== undefined && thenType !== elseType) {
    return err(
      typeMismatch(
        source,
        `the branches of "if" must have the same type, but the then branch is a ${thenType} and the else branch is a ${elseType}`,
        `make both branches the same type, such as 2 and 3, or true and false.`,
      ),
    );
  }

  return ok(thenType ?? elseType);
}

/** Checks a whole program before it runs. Only if-expressions are checked so far. */
export function check(
  source: string,
  expr: Expr,
): Result<undefined, InterpretTuffError> {
  const result = inferKind(source, expr, new Map());
  if (!result.ok) return result;

  return ok(undefined);
}
