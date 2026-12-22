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
  sameKind,
  scalarOperands,
  shortCircuits,
  ValueKind,
  type Value,
} from "./operate.ts";
import {
  MAX_PROGRAM_STEPS,
  ReferenceKind,
  lookup,
  misuse,
  resolveDeref,
  storeInto,
  toCell,
  valueOf,
  type MutableCell,
  type Scope,
} from "./scope.ts";
import { evaluateArray, evaluateIndex } from "./evaluate-array.ts";
import { runAssignElement } from "./assign-element.ts";
import {
  ExprKind,
  StatementKind,
  type AssignDerefStatement,
  type IfStatement,
  type WhileStatement,
  type Expr,
  type LetRefStatement,
  type Statement,
} from "../syntax/ast.ts";

function typeMismatch(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.evaluate, echoInput(source), cause, fix);
}

function checkSameType(
  source: string, target: string, cell: MutableCell, value: Value,
): InterpretTuffError | undefined {
  if (sameKind(cell.kind, value.kind)) return undefined;

  return typeMismatch(source, `${target} holds ${aKind(cell.kind)}, but the new value is ${aKind(value.kind)}`, `assign a value of type ${kindName(cell.kind)}, or declare a new name with let.`);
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

/** Builds an unknown-identifier error for a name that is not in scope. */
function unknownName(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.UnknownIdentifier,
    FILES.evaluate,
    echoInput(source),
    `no binding named "${echoInput(name)}" is in scope`,
    `declare "${echoInput(name)}" with let before using it, such as let ${echoInput(name)} = 1;`,
  );
}

/** Runs let NAME = &[mut] TARGET. The new name refers to TARGET, which may be a reference. */
function runLetRef(
  source: string,
  stmt: LetRefStatement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  const target = lookup(scope, stmt.target);
  if (target === undefined) {
    return err(unknownName(source, stmt.target));
  }
  if (stmt.writable && !target.mutable) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `"${echoInput(stmt.target)}" was declared without mut, so it cannot be borrowed with &mut`,
        `declare it as let mut ${echoInput(stmt.target)} = ...; to allow &mut ${echoInput(stmt.target)}.`,
      ),
    );
  }

  const bindings = new Map(scope.bindings);
  bindings.set(stmt.name, {
    mutable: stmt.mutable,
    cell: target.cell,
    reference: stmt.writable ? ReferenceKind.Mutable : ReferenceKind.Shared,
    target,
  });
  return ok({ parent: scope.parent, bindings, budget: scope.budget });
}

/**
 * Runs *NAME = expression or **NAME = expression. The reference that the last *
 * dereferences must be mutable, and the number it points to must be a value.
 */
function runAssignDeref(
  source: string,
  stmt: AssignDerefStatement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  const binding = lookup(scope, stmt.name);
  if (binding === undefined) {
    return err(unknownName(source, stmt.name));
  }

  const resolved = resolveDeref(source, stmt.name, binding, stmt.levels);
  if (!resolved.ok) return resolved;

  const { holder, place } = resolved.value;
  if (holder.reference === ReferenceKind.Shared) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `the * chain on "${echoInput(stmt.name)}" reaches a shared reference, which cannot be written through`,
        `bind the shared reference in this chain with &mut instead of &, so the write is allowed.`,
      ),
    );
  }
  if (place.reference !== ReferenceKind.Value) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `the * chain on "${echoInput(stmt.name)}" ends at a reference, so a number cannot be written into it`,
        `add one more * to reach the number, such as ${echoInput("*".repeat(stmt.levels + 1))}${echoInput(stmt.name)} = ...;`,
      ),
    );
  }

  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  const mismatch = checkSameType(
    source,
    `the value reached through ${echoInput("*".repeat(stmt.levels))}${echoInput(stmt.name)}`,
    place.cell,
    value.value,
  );
  if (mismatch !== undefined) return err(mismatch);

  storeInto(place.cell, value.value);
  return ok(scope);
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

    const bindings = new Map(scope.bindings);
    bindings.set(stmt.name, {
      mutable: stmt.mutable,
      cell: toCell(value.value),
      reference: ReferenceKind.Value,
    });
    return ok({ parent: scope.parent, bindings, budget: scope.budget });
  }
  if (stmt.kind === StatementKind.LetRef) {
    return runLetRef(source, stmt, scope);
  }
  if (stmt.kind === StatementKind.AssignDeref) {
    return runAssignDeref(source, stmt, scope);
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

  const mismatch = checkSameType(source, echoInput(stmt.name), binding.cell, value.value);
  if (mismatch !== undefined) return err(mismatch);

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
    const number = checked(expr.value, source);
    if (!number.ok) return number;

    return ok({ kind: ValueKind.Number, value: number.value });
  }
  if (expr.kind === ExprKind.Boolean) {
    return ok(booleanValue(expr.value));
  }
  if (expr.kind === ExprKind.Identifier) {
    const binding = lookup(scope, expr.name);
    if (binding === undefined) {
      return err(unknownName(source, expr.name));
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
  if (expr.kind === ExprKind.Deref) {
    const binding = lookup(scope, expr.name);
    if (binding === undefined) {
      return err(unknownName(source, expr.name));
    }

    const resolved = resolveDeref(source, expr.name, binding, expr.levels);
    if (!resolved.ok) return resolved;

    const { place } = resolved.value;
    if (place.reference !== ReferenceKind.Value) {
      return err(
        misuse(
          FILES.evaluate,
          source,
          `the * chain on "${echoInput(expr.name)}" ends at a reference, not a number`,
          `add one more * to reach the number, such as ${echoInput("*".repeat(expr.levels + 1))}${echoInput(expr.name)}.`,
        ),
      );
    }

    return ok(valueOf(place.cell));
  }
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

  if (expr.kind === ExprKind.Array) return evaluateArray(source, expr.elements, scope, evaluate);
  if (expr.kind === ExprKind.Index) return evaluateIndex(source, expr, scope, evaluate);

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
