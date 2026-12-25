// Runs the control statements: if, while and for. Each runs its bodies as blocks, and a body that yields ends the loop or branch with that
// completion. The evaluator and the block runner are passed in, so this module does not import the evaluator.
import { isTemporary } from "../../syntax/base/access.ts";
import { dropCell } from "./owner.ts";
import { BREAKING, CONTINUING, isLeaving } from "../types/exit-signals.ts";
import type { Kind } from "../types/base/kinds.ts";
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError, echoInput } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { aKind, isArrayKind, ValueKind } from "../types/base/kinds.ts";
import { isElements, isRefValue, isTyped, type Value } from "../types/base/operate.ts";
import { childScope, toCell, valueOf, type Binding, type Scope } from "../state/scope.ts";
import { carryOn, completionOf, type Completion } from "./completion.ts";
import { runBlock, type BlockRunner } from "./run-block.ts";
import { ExprKind, type Expr, type ForStatement, type IfStatement, type Statement, type WhileStatement } from "../../syntax/base/ast.ts";
import { type Turn, done, goOn, loopResults } from "../../diagnostics/result-loops.ts";

/** The walks a control statement needs: the evaluator of its conditions and iterables, and the runner of its bodies. */
export interface ControlRun {
  readonly evaluate: (source: string, expr: Expr, scope: Scope) => Result<Value, InterpretTuffError>;
  readonly blocks: BlockRunner;
}

/** The result of a block that has none: a void value, which drops nothing. */
export const VOID_RESULT: Expr = { kind: ExprKind.Void };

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

/** Runs a while loop. The condition is checked before each run of the body, which runs in its own scope. */
export function runWhile(run: ControlRun, source: string, stmt: WhileStatement, scope: Scope): Result<Completion, InterpretTuffError> {
  return loopResults<undefined, Completion, InterpretTuffError>(undefined, () => run.evaluate(source, stmt.condition, scope)
    .andThen((condition) => conditionTruth(source, "while", condition))
    .andThen((truth): Result<Turn<undefined, Completion>, InterpretTuffError> => {
      if (!truth) return ok(done(carryOn(scope)));

      return runTurn(run, source, stmt.body, childScope(scope), scope, undefined);
    }));
}

/** Runs the body of a loop once, in its own scope: a break or a yield ends the loop, and any other end, a continue included, goes on to next. */
function runTurn<S>(run: ControlRun, source: string, body: readonly Statement[], inside: Scope, scope: Scope, next: S): Result<Turn<S, Completion>, InterpretTuffError> {
  return runBlock(source, body, VOID_RESULT, inside, run.blocks).match<Result<Turn<S, Completion>, InterpretTuffError>>(
    (ran) => ok(ran.yielded ? done(completionOf(ran, scope)) : goOn(next)),
    (error) => {
      if (error === CONTINUING) return ok(goOn(next));

      return error === BREAKING ? ok(done(carryOn(scope))) : err(error);
    },
  );
}

/** The error for a for loop whose value after "in" holds no elements. */
function notIterable(source: string): InterpretTuffError {
  return typeMismatch(source, `the value after "in" in a for loop is not an array`, "a for loop goes through each element of an array.", "give the loop an array, such as for (element in array) { ... }.");
}

/** Runs a for loop over the elements of an array, each run in its own scope with the element bound to the loop's name. */
export function runFor(run: ControlRun, source: string, stmt: ForStatement, scope: Scope): Result<Completion, InterpretTuffError> {
  const iterable = run.evaluate(source, stmt.iterable, scope);
  return iterable.andThen((held) => {
    const array = isRefValue(held) ? valueOf(held.target) : held;
    if (!isElements(array) || !isArrayKind(array.kind)) {
      return err(notIterable(source));
    }

    const ran = runElements(run, source, stmt, scope, array.elements, array.kind.element);
    if (!isTemporary(stmt.iterable) || ran.match(() => false, (error) => !isLeaving(error))) return ran;

    // A temporary array ends with its loop, also when a return or a break of an outer loop leaves it.
    const dropped = dropCell(source, toCell(array), scope, { evaluateExpr: run.blocks.evaluate, run: run.blocks.call });
    return dropped.andThen(() => ran);
  });
}

/** Runs the body of a for loop once for each element. */
function runElements(run: ControlRun, source: string, stmt: ForStatement, scope: Scope, elements: readonly Value[], element: Kind): Result<Completion, InterpretTuffError> {
  return loopResults<number, Completion, InterpretTuffError>(0, (index) => {
    const value = elements[index];
    if (value === undefined) return ok(done(carryOn(scope)));

    const binding: Binding = { mutable: false, cell: toCell(value, element) };
    return runTurn(run, source, stmt.body, { ...childScope(scope), bindings: new Map([[stmt.name, binding]]) }, scope, index + 1);
  });
}

/** Runs if (condition) branch [else branch] as a statement. The branch runs in its own scope. */
export function runIfStatement(run: ControlRun, source: string, stmt: IfStatement, scope: Scope): Result<Completion, InterpretTuffError> {
  return run.evaluate(source, stmt.condition, scope).andThen((condition) => conditionTruth(source, "if", condition).andThen((truth) => {
    const branch = truth ? stmt.thenBranch : (stmt.elseBranch ?? []);
    return runBlock(source, branch, VOID_RESULT, childScope(scope), run.blocks).map((ran) => completionOf(ran, scope));
  }));
}
