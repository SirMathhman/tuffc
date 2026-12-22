import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import {
  aKind,
  applyBinary,
  applyNot,
  booleanValue,
  checked,
  isTyped,
  kindName,
  scalarOperands,
  shortCircuits,
  ValueKind,
  type Value,
  fitKind,
  literalKind,
} from "./types/operate.ts";
import { annotate, matchesType } from "./types/type-test.ts";
import {
  isScalarCell,
  MAX_PROGRAM_STEPS,
  lengthMismatchInto,
  mismatchInto,
  ReferenceKind,
  lookup,
  misuse,
  resolveDeref,
  storeInto,
  toCell,
  unknownName,
  valueOf,
  type Scope,
} from "./scope.ts";
import { evaluateArray, evaluateIndex } from "./arrays/evaluate-array.ts";
import { evaluateMatch } from "./match.ts";
import { runAssignElement } from "./arrays/assign-element.ts";
import { runAssignDeref, runLetRef } from "./arrays/references.ts";
import {
  ExprKind,
  StatementKind,
  type AssignStatement,
  type IfStatement,
  type WhileStatement,
  type Expr,
  type Statement,
} from "../syntax/ast.ts";

function typeMismatch(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.evaluate, echoInput(source), cause, fix);
}

/** Reads the truth of a condition. Only a boolean is accepted, since if and while need one. */
function conditionTruth(source: string, keyword: string, value: Value): Result<boolean, InterpretTuffError> {
  if (!isTyped(value) || value.kind !== ValueKind.Boolean) {
    return err(
      typeMismatch(
        source,
        `the condition of "${keyword}" is ${aKind(value.kind)}, but a boolean is required`,
        `make the condition a boolean, such as a comparison like 1 < 2, or true or false.`,
      ),
    );
  }

  return ok(value.value === 1n);
}

/** The most times one while loop may run its body. A loop that reaches it stops with a loop-limit diagnostic. */
export const MAX_LOOP_ITERATIONS = 10000;

/** Runs a while loop. The condition is checked before each run of the body, which runs in its own scope. */
function runWhile(
  source: string,
  stmt: WhileStatement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  let runs = 0;
  while (true) {
    const condition = evaluate(source, stmt.condition, scope);
    if (!condition.ok) return condition;

    const truth = conditionTruth(source, "while", condition.value);
    if (!truth.ok) return truth;

    if (!truth.value) return ok(scope);
    if (runs === MAX_LOOP_ITERATIONS) {
      return err(
        interpretError(
          InterpretTuffReason.LoopLimit,
          FILES.evaluate,
          echoInput(source),
          `the while loop ran more than ${MAX_LOOP_ITERATIONS} times, so it was stopped`,
          `make the condition false sooner, such as by counting toward a bound, so the loop ends within ${MAX_LOOP_ITERATIONS} runs.`,
        ),
      );
    }

    runs++;
    const ran = runStatements(source, stmt.body, { parent: scope, bindings: new Map(), budget: scope.budget });
    if (!ran.ok) return ran;
  }
}

/** Runs the statement form of if. Only the branch the condition selects runs, in its own scope. */
function runIfStatement(
  source: string,
  stmt: IfStatement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  const condition = evaluate(source, stmt.condition, scope);
  if (!condition.ok) return condition;

  const truth = conditionTruth(source, "if", condition.value);
  if (!truth.ok) return truth;

  const branch = truth.value ? stmt.thenBranch : (stmt.elseBranch ?? []);
  const ran = runStatements(source, branch, { parent: scope, bindings: new Map(), budget: scope.budget });
  if (!ran.ok) return ran;

  return ok(scope);
}

/** Runs one statement and returns the scope the statements after it see. */
function runStatement(
  source: string,
  stmt: Statement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  if (stmt.kind === StatementKind.Expression) {
    const value = evaluate(source, stmt.value, scope);
    if (!value.ok) return value;

    return ok(scope);
  }
  if (stmt.kind === StatementKind.Block) {
    const inner = runStatements(source, stmt.statements, {
      parent: scope,
      bindings: new Map(),
      budget: scope.budget,
    });
    if (!inner.ok) return inner;

    return ok(scope);
  }
  if (stmt.kind === StatementKind.Let) {
    const value = evaluate(source, stmt.value, scope);
    if (!value.ok) return value;

    const given = stmt.annotation === undefined ? ok(value.value) : annotate(source, stmt.annotation, value.value);
    if (!given.ok) return given;

    const bindings = new Map(scope.bindings);
    bindings.set(stmt.name, {
      mutable: stmt.mutable,
      cell: toCell(given.value),
      reference: ReferenceKind.Value,
    });
    return ok({ parent: scope.parent, bindings, budget: scope.budget });
  }
  if (stmt.kind === StatementKind.LetRef) {
    return runLetRef(source, stmt, scope, evaluate);
  }
  if (stmt.kind === StatementKind.AssignDeref) {
    return runAssignDeref(source, stmt, scope, evaluate);
  }
  if (stmt.kind === StatementKind.AssignElement) {
    return runAssignElement(source, stmt, scope, evaluate);
  }
  if (stmt.kind === StatementKind.If) {
    return runIfStatement(source, stmt, scope);
  }
  if (stmt.kind === StatementKind.While) {
    return runWhile(source, stmt, scope);
  }

  return runAssign(source, stmt, scope);
}

/** Runs NAME = expression ; for a binding of its own, after checking that it is mutable and that the kinds and lengths match. */
function runAssign(
  source: string,
  stmt: AssignStatement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  const binding = lookup(scope, stmt.name);
  if (binding === undefined) {
    return err(
      interpretError(
        InterpretTuffReason.UnknownIdentifier,
        FILES.evaluate,
        echoInput(source),
        `no binding named "${echoInput(stmt.name)}" is in scope`,
        `declare "${echoInput(stmt.name)}" with let before assigning to it.`,
      ),
    );
  }
  if (binding.reference !== ReferenceKind.Value) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `"${echoInput(stmt.name)}" is a reference, which cannot be assigned directly`,
        `write through it with *${echoInput(stmt.name)} = ...; instead.`,
      ),
    );
  }
  if (!binding.mutable) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `"${echoInput(stmt.name)}" was declared without mut`,
        `declare it as let mut ${echoInput(stmt.name)} = ...; to allow assignment.`,
      ),
    );
  }

  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  const mismatch = mismatchInto(
    FILES.evaluate,
    source,
    echoInput(stmt.name),
    binding.cell,
    value.value,
    `assign a value of type ${kindName(binding.cell.kind)}, or declare a new name with let.`,
  );
  if (mismatch !== undefined) return err(mismatch);

  const lengths = lengthMismatchInto(
    FILES.evaluate,
    source,
    echoInput(stmt.name),
    binding.cell,
    value.value,
    "assign an array with the same number of elements, or declare a new name with let.",
  );
  if (lengths !== undefined) return err(lengths);

  storeInto(binding.cell, value.value);
  return ok(scope);
}

/** Runs statements in order, threading the scope through each one. */
/** Uses one statement run from the program's budget. Stops with a loop-limit diagnostic when none is left. */
function spendStep(source: string, scope: Scope): InterpretTuffError | undefined {
  if (scope.budget.remaining === 0) {
    return interpretError(
      InterpretTuffReason.LoopLimit,
      FILES.evaluate,
      echoInput(source),
      `the program ran more than ${MAX_PROGRAM_STEPS} statements in total, so it was stopped`,
      `reduce the nesting or the bounds of the loops so the program runs fewer statements.`,
    );
  }

  scope.budget.remaining -= 1;
  return undefined;
}

function runStatements(
  source: string,
  statements: readonly Statement[],
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  let current = scope;
  for (const stmt of statements) {
    const spent = spendStep(source, current);
    if (spent !== undefined) return err(spent);

    const next = runStatement(source, stmt, current);
    if (!next.ok) return next;

    current = next.value;
  }

  return ok(current);
}

/** Reads the number that a * chain on a name reaches. The chain must end at a number, not a reference or an array. */
function evaluateDeref(
  source: string,
  name: string,
  levels: number,
  scope: Scope,
): Result<Value, InterpretTuffError> {
  const binding = lookup(scope, name);
  if (binding === undefined) {
    return err(unknownName(FILES.evaluate, source, name));
  }

  const resolved = resolveDeref(source, name, binding, levels);
  if (!resolved.ok) return resolved;

  const { place } = resolved.value;
  if (place.reference !== ReferenceKind.Value) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `the * chain on "${echoInput(name)}" ends at a reference, not a number`,
        `add one more * to reach the number, such as ${echoInput("*".repeat(levels + 1))}${echoInput(name)}.`,
      ),
    );
  }
  if (!isScalarCell(place.cell)) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `the * chain on "${echoInput(name)}" reaches an array, which cannot be read as a whole with *`,
        `read one element instead, such as ${echoInput(name)}[0].`,
      ),
    );
  }

  return ok(valueOf(place.cell));
}

/**
 * Computes the value of an expression tree in a scope. Each intermediate
 * result must stay in the safe integer range. A block gets its own scope.
 */
export function evaluate(
  source: string,
  expr: Expr,
  scope: Scope,
): Result<Value, InterpretTuffError> {
  if (expr.kind === ExprKind.Literal) {
    const kind = literalKind(expr.suffix);
    const number = fitKind(kind, expr.value, source);
    if (!number.ok) return number;

    return ok({ kind, value: number.value });
  }
  if (expr.kind === ExprKind.Boolean) {
    return ok(booleanValue(expr.value));
  }
  if (expr.kind === ExprKind.Identifier) {
    const binding = lookup(scope, expr.name);
    if (binding === undefined) {
      return err(unknownName(FILES.evaluate, source, expr.name));
    }

    if (binding.reference !== ReferenceKind.Value) {
      return err(
        misuse(
          FILES.evaluate,
          source,
          `"${echoInput(expr.name)}" is a reference, not a number`,
          `read the value it refers to with *${echoInput(expr.name)}.`,
        ),
      );
    }

    return ok(valueOf(binding.cell));
  }
  if (expr.kind === ExprKind.Deref) return evaluateDeref(source, expr.name, expr.levels, scope);
  if (expr.kind === ExprKind.Block) {
    const inner = runStatements(source, expr.statements, {
      parent: scope,
      bindings: new Map(),
      budget: scope.budget,
    });
    if (!inner.ok) return inner;

    return evaluate(source, expr.result, inner.value);
  }

  if (expr.kind === ExprKind.If) {
    const condition = evaluate(source, expr.condition, scope);
    if (!condition.ok) return condition;

    const truth = conditionTruth(source, "if", condition.value);
    if (!truth.ok) return truth;

    const branch = truth.value ? expr.thenBranch : expr.elseBranch;
    return evaluate(source, branch, scope);
  }

  if (expr.kind === ExprKind.Match) return evaluateMatch(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Array) return evaluateArray(source, expr.elements, scope, evaluate);
  if (expr.kind === ExprKind.Index) return evaluateIndex(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Is) {
    const operand = evaluate(source, expr.operand, scope);
    if (!operand.ok) return operand;

    return ok(booleanValue(matchesType(operand.value, expr.type)));
  }

  if (expr.kind === ExprKind.Not) {
    const operand = evaluate(source, expr.operand, scope);
    if (!operand.ok) return operand;

    return applyNot(source, operand.value);
  }

  const left = evaluate(source, expr.left, scope);
  if (!left.ok) return left;
  if (shortCircuits(expr.op, left.value)) return left;

  const right = evaluate(source, expr.right, scope);
  if (!right.ok) return right;

  const operands = scalarOperands(source, expr.op, left.value, right.value);
  if (!operands.ok) return operands;

  return applyBinary(source, expr.op, operands.value[0], operands.value[1]);
}
