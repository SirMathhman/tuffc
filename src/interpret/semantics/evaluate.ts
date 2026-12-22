import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { aKind, isArrayKind, isParamKind, isSizedKind, kindName, ValueKind, literalKind } from "./types/kinds.ts";
import { applyBinary, applyNot, booleanValue, checked, isElements, isRefValue, isTyped, scalarOperands, shortCircuits, type Value, fitKind } from "./types/operate.ts";
import { annotate, kindOfType, matchesType, typedLiteralKind } from "./types/type-test.ts";
import { substitute } from "../syntax/types/instantiate.ts";
import {
  isRefCell,
  lengthMismatchInto,
  mismatchInto,
  lookup,
  misuse,
  storeInto,
  toCell,
  unknownName,
  immutableName,
  aliasAsValue,
  valueOf,
  type Binding,
  type Scope,
  childScope,
  spendStep,
  declareFunction,
  lookupFunction,
} from "./scope.ts";
import { evaluateAccess, evaluateAnnotatedArray, evaluateArray } from "./arrays/evaluate-array.ts";
import { evaluateMatch } from "./matching/match.ts";
import { sizedValue } from "./matching/joined.ts";
import type { LetStatement } from "../syntax/ast.ts";
import { adoptedKind } from "./adoption.ts";
import { lookupLocal, thisValue } from "./this-scope.ts";
import { evaluateStruct } from "./structs/evaluate-struct.ts";
import { evaluateCall, runFn } from "./calls/evaluate-call.ts";
import { runBlock, type BlockRunner } from "./drop/run-block.ts";
import { carryOn, completionOf, type Completion } from "./completion.ts";
import { runYield } from "./yield/run-yield.ts";
import { dropOwnerOf, invokeDrop } from "./drop/owner.ts";
import { movedReads } from "./drop/move-reads.ts";
import { exportMembers } from "./export-members.ts";

import { fnValueOf, lambdaValue } from "./fn-values/fn-value.ts";
import { operatorExpansion } from "./struct-equality.ts";
import { runAssignElement } from "./arrays/assign-element.ts";
import { evaluateDeref, evaluateRef, runAssignDeref } from "./arrays/references.ts";
import { runIsPattern, runLetPattern } from "./matching/patterns.ts";
import {
  ExprKind,
  StatementKind,
  type AssignStatement,
  type BlockStatement,
  type NamespaceStatement,
  type YieldStatement,
  type ForStatement,
  type IfStatement,
  type WhileStatement,
  type Expr,
  type Statement,
  TypeKind,
} from "../syntax/ast.ts";

/** The result of a block that has none: a void value, which drops nothing. */
const VOID_RESULT: Expr = { kind: ExprKind.Void };

/** What the blocks of this module run with: its statements, its expressions, and the body of a fn. */
const BLOCK_RUNNER: BlockRunner = { statement: runStatement, evaluate, call: runFn };

function typeMismatch(source: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.evaluate, echoInput(source), cause, why, fix);
}

/** Reads the truth of a condition. Only a boolean is accepted, since if and while need one. */
function conditionTruth(source: string, keyword: string, value: Value): Result<boolean, InterpretTuffError> {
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

/** The most times one while loop may run its body. A loop that reaches it stops with a loop-limit diagnostic. */
export const MAX_LOOP_ITERATIONS = 10000;

/** Runs a while loop. The condition is checked before each run of the body, which runs in its own scope. */
function runWhile(
  source: string,
  stmt: WhileStatement,
  scope: Scope,
): Result<Completion, InterpretTuffError> {
  let runs = 0;
  while (true) {
    const condition = evaluate(source, stmt.condition, scope);
    if (!condition.ok) return condition;

    const truth = conditionTruth(source, "while", condition.value);
    if (!truth.ok) return truth;

    if (!truth.value) return ok(carryOn(scope));
    if (runs === MAX_LOOP_ITERATIONS) {
      return err(
        interpretError(
          InterpretTuffReason.LoopLimit,
          FILES.evaluate,
          echoInput(source),
          `the while loop ran more than ${MAX_LOOP_ITERATIONS} times, so it was stopped`,
          "a loop is stopped after a fixed number of runs, so a program cannot run forever.",
          `make the condition false sooner, such as by counting toward a bound, so the loop ends within ${MAX_LOOP_ITERATIONS} runs.`,
        ),
      );
    }

    runs++;
    const ran = runBlock(source, stmt.body, VOID_RESULT, childScope(scope), BLOCK_RUNNER);
    if (!ran.ok) return ran;
    if (ran.value.yielded) return ok(completionOf(ran.value, scope));
  }
}

/**
 * Runs a for loop: the body runs once for each element of the array, in a scope of its own, which binds the name to a
 * read-only copy of that element. The checker has already found the iterable to be an array.
 */
function runFor(source: string, stmt: ForStatement, scope: Scope): Result<Completion, InterpretTuffError> {
  const iterable = evaluate(source, stmt.iterable, scope);
  if (!iterable.ok) return iterable;

  // A reference to an array goes through the array it points to.
  const held = iterable.value;
  const array = isRefValue(held) ? valueOf(held.target) : held;
  if (!isElements(array) || !isArrayKind(array.kind)) {
    return err(typeMismatch(source, `the value after "in" in a for loop is not an array`, "a for loop goes through each element of an array.", "give the loop an array, such as for (element in array) { ... }."));
  }

  const element = array.kind.element;
  for (const value of array.elements) {
    const spent = spendStep(source, scope);
    if (spent !== undefined) return err(spent);

    const binding: Binding = { mutable: false, cell: toCell(value, element) };
    const ran = runBlock(source, stmt.body, VOID_RESULT, { ...childScope(scope), bindings: new Map([[stmt.name, binding]]) }, BLOCK_RUNNER);
    if (!ran.ok) return ran;
    if (ran.value.yielded) return ok(completionOf(ran.value, scope));
  }

  return ok(carryOn(scope));
}

/** Runs the statement form of if. Only the branch the condition selects runs, in its own scope. */
function runIfStatement(
  source: string,
  stmt: IfStatement,
  scope: Scope,
): Result<Completion, InterpretTuffError> {
  const condition = evaluate(source, stmt.condition, scope);
  if (!condition.ok) return condition;

  const truth = conditionTruth(source, "if", condition.value);
  if (!truth.ok) return truth;

  const branch = truth.value ? stmt.thenBranch : (stmt.elseBranch ?? []);
  const ran = runBlock(source, branch, VOID_RESULT, childScope(scope), BLOCK_RUNNER);
  if (!ran.ok) return ran;

  return ok(completionOf(ran.value, scope));
}

/** Runs one statement and returns the scope the statements after it see. */
/**
 * The sized type an unannotated let takes at run time. A type parameter it adopted is given the sized type of its argument in this
 * call, so each call of a generic fn runs with the type its argument gives.
 */
function sizedLet(stmt: LetStatement, scope: Scope): ValueKind | undefined {
  const adopted = adoptedKind(stmt);
  if (adopted === undefined || !isParamKind(adopted)) return adopted;

  const argument = scope.typeArgs.get(adopted.param);
  const kind = argument === undefined ? undefined : kindOfType(argument);
  return typeof kind === "string" && isSizedKind(kind) ? kind : undefined;
}

/**
 * The value an unannotated let binds. A plain number takes the sized type its let adopted, as the checker found, and must fit it.
 */
function adoptLet(source: string, stmt: LetStatement, value: Value, scope: Scope): Result<Value, InterpretTuffError> {
  const sized = sizedLet(stmt, scope);
  if (sized === undefined || !isTyped(value) || value.kind !== ValueKind.Number) return ok(value);

  const fit = fitKind(sized, value.value, source);
  if (!fit.ok) return fit;

  return ok({ kind: sized, value: fit.value });
}

/** Runs one statement and gives how it completed: carried on in a scope, or yielded, which leaves the block that holds it. */
function runStatement(source: string, stmt: Statement, scope: Scope): Result<Completion, InterpretTuffError> {
  if (stmt.kind === StatementKind.Yield) return runYield(source, stmt, scope, evaluate);
  if (stmt.kind === StatementKind.Block) {
    const inner = runBlock(source, stmt.statements, VOID_RESULT, childScope(scope), BLOCK_RUNNER);
    if (!inner.ok) return inner;

    return ok(completionOf(inner.value, scope));
  }
  if (stmt.kind === StatementKind.If) return runIfStatement(source, stmt, scope);
  if (stmt.kind === StatementKind.While) return runWhile(source, stmt, scope);
  if (stmt.kind === StatementKind.For) return runFor(source, stmt, scope);
  if (stmt.kind === StatementKind.Namespace) {
    const inner = runStatements(source, stmt.statements, childScope(scope));
    if (!inner.ok || inner.value.yielded) return inner;

    return ok(carryOn(exportMembers(stmt, scope, inner.value.scope)));
  }

  const carried = runCarried(source, stmt, scope);
  if (!carried.ok) return carried;

  return ok(carryOn(carried.value));
}

/** The statements that always carry on in their scope: every statement but a yield and the ones that hold blocks. */
type CarriedStatement = Exclude<Statement, BlockStatement | IfStatement | WhileStatement | ForStatement | NamespaceStatement | YieldStatement>;

/** Runs a statement that always carries on in its scope. */
function runCarried(
  source: string,
  stmt: CarriedStatement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  if (stmt.kind === StatementKind.Expression) {
    const value = evaluate(source, stmt.value, scope);
    if (!value.ok) return value;

    return ok(scope);
  }
  if (stmt.kind === StatementKind.Let) {
    // The annotation names the type arguments of the scope it runs in, so they are put in place first.
    const annotation = stmt.annotation === undefined ? undefined : substitute(stmt.annotation, scope.typeArgs);
    const value = annotation?.kind === TypeKind.Array && stmt.value.kind === ExprKind.Array
      ? evaluateAnnotatedArray(source, stmt.value.elements, annotation, scope, evaluate)
      : evaluate(source, stmt.value, scope);
    if (!value.ok) return value;

    const given = annotation === undefined ? adoptLet(source, stmt, value.value, scope) : annotate(source, annotation, value.value);
    if (!given.ok) return given;

    const bindings = new Map(scope.bindings);
    bindings.set(stmt.name, {
      mutable: stmt.mutable,
      out: stmt.out === true,
      cell: toCell(given.value, annotation === undefined ? undefined : kindOfType(annotation)),
      owner: dropOwnerOf(scope, given.value),
    });
    return ok({ ...scope, bindings });
  }
  if (stmt.kind === StatementKind.LetPattern) return runLetPattern(source, stmt, scope, evaluate);
  if (stmt.kind === StatementKind.Fn) return ok(declareFunction(stmt, scope));
  // An out fn is a method of the struct its fn returns, so it is not a function of the scope.
  if (stmt.kind === StatementKind.OutFn) return ok(scope);
  if (stmt.kind === StatementKind.AssignDeref) {
    return runAssignDeref(source, stmt, scope, evaluate);
  }
  if (stmt.kind === StatementKind.AssignElement) {
    return runAssignElement(source, stmt, scope, evaluate);
  }

  return runAssign(source, stmt, scope);
}

/** Runs NAME = expression ; where NAME holds a reference, which only another reference can replace. */
function runAssignRef(source: string, stmt: AssignStatement, binding: Binding, scope: Scope): Result<Scope, InterpretTuffError> {
  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;
  if (!isRefValue(value.value)) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `"${echoInput(stmt.name)}" is a reference, so only another reference can be assigned to it`,
        "a reference is a place of its own, and a value assigned to the name would replace the reference, not the value it points to.",
        `write through it with *${echoInput(stmt.name)} = ...; instead, or assign a reference such as &x.`,
      ),
    );
  }
  if (!binding.mutable) return err(immutableName(source, stmt.name));

  const mismatch = mismatchInto(
    FILES.evaluate,
    source,
    echoInput(stmt.name),
    binding.cell,
    value.value,
    "the name holds one type, and the new value has another.",
    `assign a value of type ${kindName(binding.cell.kind)}, or declare a new name with let.`,
  );
  if (mismatch !== undefined) return err(mismatch);

  const lengths = lengthMismatchInto(
    FILES.evaluate,
    source,
    echoInput(stmt.name),
    binding.cell,
    value.value,
    "an array's length is part of its type, so a value with another length cannot be stored in the name.",
    "assign a reference to an array with the same number of elements, or declare a new name with let.",
  );
  if (lengths !== undefined) return err(lengths);

  storeInto(binding.cell, value.value);
  return ok(scope);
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
        "an assignment writes to a name, and no binding of that name is in scope.",
        `declare "${echoInput(stmt.name)}" with let before assigning to it.`,
      ),
    );
  }
  if (isRefCell(binding.cell)) return runAssignRef(source, stmt, binding, scope);
  if (!binding.mutable) return err(immutableName(source, stmt.name));

  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  const mismatch = mismatchInto(
    FILES.evaluate,
    source,
    echoInput(stmt.name),
    binding.cell,
    value.value,
    "the name holds one type, and the new value has another.",
    `assign a value of type ${kindName(binding.cell.kind)}, or declare a new name with let.`,
  );
  if (mismatch !== undefined) return err(mismatch);

  const lengths = lengthMismatchInto(
    FILES.evaluate,
    source,
    echoInput(stmt.name),
    binding.cell,
    value.value,
    "an array's length is part of its type, so a value with another length cannot be stored in the name.",
    "assign an array with the same number of elements, or declare a new name with let.",
  );
  if (lengths !== undefined) return err(lengths);

  // The old value of an owning name is dropped before the new one is stored, unless a move has taken it out of the name.
  const dropped = invokeDrop(source, binding, evaluate, runFn);
  if (!dropped.ok) return dropped;

  storeInto(binding.cell, value.value);
  // The new value is owned by the name too, since the name's kind has a drop, so the name holds it again.
  if (binding.owner !== undefined) binding.owner.moved = false;

  return ok(scope);
}

/** Runs statements in order, threading the scope through each one. */
function runStatements(
  source: string,
  statements: readonly Statement[],
  scope: Scope,
): Result<Completion, InterpretTuffError> {
  let current = scope;
  for (const stmt of statements) {
    const spent = spendStep(source, current);
    if (spent !== undefined) return err(spent);

    const next = runStatement(source, stmt, current);
    if (!next.ok) return next;
    if (next.value.yielded) return next;

    current = next.value.scope;
  }

  return ok(carryOn(current));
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
    const kind = typedLiteralKind(expr) ?? literalKind(expr.suffix);
    const number = fitKind(kind, expr.value, source);
    if (!number.ok) return number;

    return ok({ kind, value: number.value });
  }
  if (expr.kind === ExprKind.Boolean) {
    return ok(booleanValue(expr.value));
  }
  if (expr.kind === ExprKind.Void) return ok({ kind: ValueKind.Void, value: 0n });
  if (expr.kind === ExprKind.ThisScope) return thisValue(source, scope, expr.out === true);
  if (expr.kind === ExprKind.Identifier && expr.local === true) {
    const local = lookupLocal(source, scope, expr.name);
    return local.ok ? ok(valueOf(local.value.cell)) : local;
  }
  if (expr.kind === ExprKind.Identifier) {
    const binding = lookup(scope, expr.name);
    if (binding === undefined) {
      // A declared fn used as a value, such as add in let f = add;.
      const declared = lookupFunction(scope, expr.name);
      if (declared !== undefined) return ok(fnValueOf(declared, evaluate));

      return err(expr.alias ? aliasAsValue(FILES.evaluate, source, expr.name) : unknownName(FILES.evaluate, source, expr.name));
    }

    if (movedReads.has(expr) && binding.owner !== undefined) binding.owner.moved = true;

    return ok(valueOf(binding.cell));
  }
  if (expr.kind === ExprKind.Lambda) return ok(lambdaValue(expr, scope, evaluate));
  if (expr.kind === ExprKind.Deref) return evaluateDeref(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Ref) return evaluateRef(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Block) {
    const ran = runBlock(source, expr.statements, expr.result, childScope(scope), BLOCK_RUNNER);
    if (!ran.ok) return ran;

    return sizedValue(source, expr, ok(ran.value.value));
  }

  if (expr.kind === ExprKind.If) {
    const condition = evaluate(source, expr.condition, scope);
    if (!condition.ok) return condition;

    const truth = conditionTruth(source, "if", condition.value);
    if (!truth.ok) return truth;

    const branch = truth.value ? expr.thenBranch : expr.elseBranch;
    return sizedValue(source, expr, evaluate(source, branch, scope));
  }

  if (expr.kind === ExprKind.Call) return evaluateCall(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Match) return sizedValue(source, expr, evaluateMatch(source, expr, scope, evaluate));
  if (expr.kind === ExprKind.Array) return evaluateArray(source, expr.elements, scope, evaluate);
  if (expr.kind === ExprKind.Index || expr.kind === ExprKind.Field) return evaluateAccess(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Struct) return evaluateStruct(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.IsPattern) return runIsPattern(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Is) {
    const operand = evaluate(source, expr.operand, scope);
    if (!operand.ok) return operand;

    return ok(booleanValue(matchesType(operand.value, substitute(expr.type, scope.typeArgs))));
  }

  if (expr.kind === ExprKind.Not) {
    const operand = evaluate(source, expr.operand, scope);
    if (!operand.ok) return operand;

    return applyNot(source, operand.value);
  }

  const expansion = operatorExpansion(expr);
  if (expansion !== undefined) return evaluate(source, expansion, scope);

  const left = evaluate(source, expr.left, scope);
  if (!left.ok) return left;
  if (shortCircuits(expr.op, left.value)) return left;

  const right = evaluate(source, expr.right, scope);
  if (!right.ok) return right;

  const operands = scalarOperands(source, expr.op, left.value, right.value);
  if (!operands.ok) return operands;

  return applyBinary(source, expr.op, operands.value[0], operands.value[1]);
}
