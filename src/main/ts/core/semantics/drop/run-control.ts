// Runs the control statements: if, while and for. Each runs its bodies as blocks, and a body that yields ends the loop or branch with that
// completion. The evaluator and the block runner are passed in, so this module does not import the evaluator.
import { isTemporary } from "../../syntax/base/access.ts";
import { dropCell } from "./owner.ts";
import { RETURNING } from "../types/returning.ts";
import type { Kind } from "../types/base/kinds.ts";
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError, echoInput } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { aKind, isArrayKind, ValueKind } from "../types/base/kinds.ts";
import { isElements, isRefValue, isTyped, type Value } from "../types/base/operate.ts";
import { childScope, spendStep, toCell, valueOf, type Binding, type Scope } from "../state/scope.ts";
import { carryOn, completionOf, type Completion } from "./completion.ts";
import { runBlock, type BlockRunner } from "./run-block.ts";
import { ExprKind, type Expr, type ForStatement, type IfStatement, type WhileStatement } from "../../syntax/base/ast.ts";

/** The walks a control statement needs: the evaluator of its conditions and iterables, and the runner of its bodies. */
export interface ControlRun {
  readonly evaluate: (source: string, expr: Expr, scope: Scope) => Result<Value, InterpretTuffError>;
  readonly blocks: BlockRunner;
}

/** The result of a block that has none: a void value, which drops nothing. */
export const VOID_RESULT: Expr = { kind: ExprKind.Void };

/** The most times one while loop may run its body. A loop that reaches it stops with a loop-limit diagnostic. */
const MAX_LOOP_ITERATIONS = 10000;

function typeMismatch(source: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.evaluate, echoInput(source), cause, why, fix);
}

/** Reads the truth of a condition. Only a boolean is accepted, since if and while need one. */
export function conditionTruth(source: string, keyword: string, value: Value): Result<boolean, InterpretTuffError> {
  if (!isTyped(value) || value.kind !== ValueKind.Boolean) {
    return err(
      typeMismatch(
        source,
        `the condition of "${keyword}" is ${aKind(value.kind)}, but a boolean is required`,
        "if and while branch on a boolean, and this condition is not one.",
        `make the condition a boolean, such as a comparison like 1 < 2, or true or false.`,
      ),
    );
  }

  return ok(value.value === 1n);
}

/** The error for a while loop that runs its body more than the most times allowed. */
function loopLimit(source: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.LoopLimit,
    FILES.evaluate,
    echoInput(source),
    `the while loop ran more than ${MAX_LOOP_ITERATIONS} times, so it was stopped`,
    "a loop is stopped after a fixed number of runs, so a program cannot run forever.",
    `make the condition false sooner, such as by counting toward a bound, so the loop ends within ${MAX_LOOP_ITERATIONS} runs.`,
  );
}

/** Runs a while loop. The condition is checked before each run of the body, which runs in its own scope. */
export function runWhile(run: ControlRun, source: string, stmt: WhileStatement, scope: Scope): Result<Completion, InterpretTuffError> {
  let runs = 0;
  while (true) {
    const condition = run.evaluate(source, stmt.condition, scope);
    if (!condition.ok) return condition;

    const truth = conditionTruth(source, "while", condition.value);
    if (!truth.ok) return truth;

    if (!truth.value) return ok(carryOn(scope));
    if (runs === MAX_LOOP_ITERATIONS) {
      return err(loopLimit(source));
    }

    runs++;
    const ran = runBlock(source, stmt.body, VOID_RESULT, childScope(scope), run.blocks);
    if (!ran.ok) return ran;
    if (ran.value.yielded) return ok(completionOf(ran.value, scope));
  }
}

/** The error for a for loop whose value after "in" holds no elements. */
function notIterable(source: string): InterpretTuffError {
  return typeMismatch(source, `the value after "in" in a for loop is not an array`, "a for loop goes through each element of an array.", "give the loop an array, such as for (element in array) { ... }.");
}

/** Runs a for loop over the elements of an array, each run in its own scope with the element bound to the loop's name. */
export function runFor(run: ControlRun, source: string, stmt: ForStatement, scope: Scope): Result<Completion, InterpretTuffError> {
  const iterable = run.evaluate(source, stmt.iterable, scope);
  if (!iterable.ok) return iterable;

  // A reference to an array goes through the array it points to.
  const held = iterable.value;
  const array = isRefValue(held) ? valueOf(held.target) : held;
  if (!isElements(array) || !isArrayKind(array.kind)) {
    return err(notIterable(source));
  }

  const ran = runElements(run, source, stmt, scope, array.elements, array.kind.element);
  if (!isTemporary(stmt.iterable) || (!ran.ok && ran.error !== RETURNING)) return ran;

  // A temporary array ends with its loop, also when a return leaves it.
  const dropped = dropCell(source, toCell(array), scope, { evaluateExpr: run.blocks.evaluate, run: run.blocks.call });
  return dropped.ok ? ran : dropped;
}

/** Runs the body of a for loop once for each element. */
function runElements(run: ControlRun, source: string, stmt: ForStatement, scope: Scope, elements: readonly Value[], element: Kind): Result<Completion, InterpretTuffError> {
  for (const value of elements) {
    const spent = spendStep(source, scope);
    if (spent !== undefined) return err(spent);

    const binding: Binding = { mutable: false, cell: toCell(value, element) };
    const ran = runBlock(source, stmt.body, VOID_RESULT, { ...childScope(scope), bindings: new Map([[stmt.name, binding]]) }, run.blocks);
    if (!ran.ok) return ran;
    if (ran.value.yielded) return ok(completionOf(ran.value, scope));
  }

  return ok(carryOn(scope));
}

/** Runs if (condition) branch [else branch] as a statement. The branch runs in its own scope. */
export function runIfStatement(run: ControlRun, source: string, stmt: IfStatement, scope: Scope): Result<Completion, InterpretTuffError> {
  const condition = run.evaluate(source, stmt.condition, scope);
  if (!condition.ok) return condition;

  const truth = conditionTruth(source, "if", condition.value);
  if (!truth.ok) return truth;

  const branch = truth.value ? stmt.thenBranch : (stmt.elseBranch ?? []);
  const ran = runBlock(source, branch, VOID_RESULT, childScope(scope), run.blocks);
  if (!ran.ok) return ran;

  return ok(completionOf(ran.value, scope));
}
