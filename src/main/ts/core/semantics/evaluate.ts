import type { LiteralExpr } from "../syntax/base/ast.ts";
import { compareText, textValue } from "./arrays/text.ts";
import { isFresh, isPlace } from "../syntax/base/access.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { aKind, isArrayKind, isParamKind, isSizedKind, isStructKind, kindName, ValueKind, literalKind } from "./types/base/kinds.ts";
import { applyBinary, applyNot, booleanValue, checked, isElements, isRefValue, isTyped, scalarOperands, shortCircuits, type Value, fitKind } from "./types/base/operate.ts";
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
  type MutableCell,
  type Scope,
  childScope,
  declareFunction,
  declareRunAhead,
  lookupFunction,
} from "./state/scope.ts";
import { evaluateAccess, evaluateAnnotatedArray, evaluateArray, evaluateRepeat, type DropReplaced, type EvaluateExpr } from "./arrays/evaluate-array.ts";
import { evaluateMatch } from "./control/match.ts";
import { sizedValue } from "./control/joined.ts";
import type { LetStatement } from "../syntax/base/ast.ts";
import { adoptedKind } from "./state/adoption.ts";
import { lookupLocal, thisValue } from "./functions/this-scope.ts";
import { evaluateStruct } from "./structs/evaluate-struct.ts";
import { evaluateCall, runFn } from "./calls/evaluate-call.ts";
import { runBlock, type BlockRunner } from "./drop/run-block.ts";
import { carryOn, completionOf, type Completion } from "./drop/completion.ts";
import { runYield } from "./control/run-yield.ts";
import { BREAKING, CONTINUING } from "./types/exit-signals.ts";
import { runReturn } from "./control/run-return.ts";
import { VOID_RESULT, conditionTruth, runFor, runIfStatement, runWhile, type ControlRun } from "./drop/run-control.ts";
import { dropOwnerOf, dropCell } from "./drop/owner.ts";
import { movedReads } from "./types/move-reads.ts";
import { exportMembers } from "./state/export-members.ts";

import { fnValueOf, lambdaValue } from "./functions/fn-value.ts";
import { operatorExpansion } from "./state/struct-equality.ts";
import { runAssignElement } from "./arrays/assign-element.ts";
import { evaluateDeref, evaluateRef, runAssignDeref } from "./arrays/references.ts";
import { runIsPattern, runLetPattern } from "./control/patterns.ts";
import { evaluateHost } from "./calls/host/host.ts";
import {
  ExprKind,
  StatementKind,
  type AssignStatement,
  type BlockStatement,
  type NamespaceStatement,
  type YieldStatement,
  type BreakStatement,
  type ContinueStatement,
  type ReturnStatement,
  type ForStatement,
  type IfStatement,
  type WhileStatement,
  type Expr,
  type Statement,
  TypeKind,
} from "../syntax/base/ast.ts";
import { done, goOn, loopResults } from "../diagnostics/result-loops.ts";

/** What the blocks of this module run with: its statements, its expressions, and the body of a fn. */
const BLOCK_RUNNER: BlockRunner = { statement: runStatement, evaluate, call: runFn };

/** The control statements' walks: the evaluator and the block runner of this module. */
const CONTROL: ControlRun = { evaluate, blocks: BLOCK_RUNNER };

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

  return fitKind(sized, value.value, source).map((fit) => ({ kind: sized, value: fit }));
}

import { runStarting } from "./functions/recursion.ts";

/** Runs one statement and gives how it completed: carried on in a scope, or yielded, which leaves the block that holds it. */
function runStatement(source: string, stmt: Statement, scope: Scope): Result<Completion, InterpretTuffError> {
  if (stmt.kind === StatementKind.Yield) return runYield(source, stmt, scope, evaluate);
  if (stmt.kind === StatementKind.Return) return runReturn(source, stmt, scope, evaluate);
  if (stmt.kind === StatementKind.Break) return err(BREAKING);
  if (stmt.kind === StatementKind.Continue) return err(CONTINUING);
  if (stmt.kind === StatementKind.Block) {
    return runBlock(source, stmt.statements, VOID_RESULT, childScope(scope), BLOCK_RUNNER).map((inner) => completionOf(inner, scope));
  }
  if (stmt.kind === StatementKind.If) return runIfStatement(CONTROL, source, stmt, scope);
  if (stmt.kind === StatementKind.While) return runWhile(CONTROL, source, stmt, scope);
  if (stmt.kind === StatementKind.For) return runFor(CONTROL, source, stmt, scope);
  if (stmt.kind === StatementKind.Namespace) {
    const inner = runStatements(source, stmt.statements, childScope(scope));
    return inner.andThen((completion) => (completion.yielded ? inner : ok(carryOn(exportMembers(stmt, scope, completion.scope)))));
  }

  return runCarried(source, stmt, scope).map((carried) => carryOn(carried));
}

/** The statements that always carry on in their scope: every statement but a yield and the ones that hold blocks. */
type CarriedStatement = Exclude<Statement, BlockStatement | IfStatement | WhileStatement | ForStatement | NamespaceStatement | YieldStatement | ReturnStatement | BreakStatement | ContinueStatement>;

/** Runs a statement that always carries on in its scope. */
function runCarried(
  source: string,
  stmt: CarriedStatement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  if (stmt.kind === StatementKind.Expression) {
    const value = evaluate(source, stmt.value, scope);
    return value.andThen((valueValue) => {
      // A value that no name takes ends with its statement.
      const dropped = isPlace(stmt.value) ? ok(undefined) : dropsReplaced(source, scope)(toCell(valueValue));
      return dropped.map(() => scope);
    });
  }
  if (stmt.kind === StatementKind.Let) {
    // The annotation names the type arguments of the scope it runs in, so they are put in place first.
    const annotation = stmt.annotation === undefined ? undefined : substitute(stmt.annotation, scope.typeArgs);
    const value = annotation?.kind === TypeKind.Array && stmt.value.kind === ExprKind.Array && stmt.value.repeat === undefined
      ? evaluateAnnotatedArray(source, stmt.value.elements, annotation, scope, evaluate, dropsReplaced(source, scope))
      : evaluate(source, stmt.value, scope);
    return value.andThen((valueValue) => (annotation === undefined ? adoptLet(source, stmt, valueValue, scope) : annotate(source, annotation, valueValue)).andThen((given) => {
      const bindings = new Map(scope.bindings);
      const binding: Binding = {
        mutable: stmt.mutable,
        out: stmt.out === true,
        hidden: stmt.captured === true,
        cell: toCell(given, annotation === undefined ? undefined : kindOfType(annotation)),
        owner: dropOwnerOf(scope, given),
      };
      bindings.set(stmt.name, binding);
      linkModules(scope, binding.cell);

      return ok({ ...scope, bindings });
    }));
  }
  if (stmt.kind === StatementKind.LetPattern) return runLetPattern(source, stmt, scope, evaluate);
  if (stmt.kind === StatementKind.Fn) {
    const run = runStarting(stmt);
    return ok(declareFunction(stmt, run === undefined || run.ahead.length === 0 ? scope : declareRunAhead(run.members, run.ahead, scope)));
  }
  // An out fn is a method of the struct its fn returns, so it is not a function of the scope.
  if (stmt.kind === StatementKind.OutFn || stmt.kind === StatementKind.Satisfies) return ok(scope);
  if (stmt.kind === StatementKind.AssignDeref) {
    return runAssignDeref(source, stmt, scope, evaluate, dropsReplaced(source, scope));
  }
  if (stmt.kind === StatementKind.AssignElement) {
    return runAssignElement(source, stmt, scope, evaluate, dropsReplaced(source, scope));
  }

  return runAssign(source, stmt, scope);
}

/** Runs NAME = expression ; where NAME holds a reference, which only another reference can replace. */
function runAssignRef(source: string, stmt: AssignStatement, binding: Binding, scope: Scope, evaluateExpr: EvaluateExpr): Result<Scope, InterpretTuffError> {
  const value = evaluateExpr(source, stmt.value, scope);
  return value.andThen((valueValue) => {
    if (!isRefValue(valueValue)) {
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
    if (!binding.mutable) return err(immutableName(FILES.evaluate, source, stmt.name));

    const mismatch = mismatchInto(
      FILES.evaluate,
      source,
      echoInput(stmt.name),
      binding.cell,
      valueValue,
      "the name holds one type, and the new value has another.",
      `assign a value of type ${kindName(binding.cell.kind)}, or declare a new name with let.`,
    );
    if (mismatch !== undefined) return err(mismatch);

    const lengths = lengthMismatchInto(
      FILES.evaluate,
      source,
      echoInput(stmt.name),
      binding.cell,
      valueValue,
      "an array's length is part of its type, so a value with another length cannot be stored in the name.",
      "assign a reference to an array with the same number of elements, or declare a new name with let.",
    );
    if (lengths !== undefined) return err(lengths);

    storeInto(binding.cell, valueValue);
    return ok(scope);
  });
}

/** Drops the value that an assignment through a reference, or to a part, is about to replace. */
function dropsReplaced(source: string, scope: Scope): DropReplaced {
  return (cell) => dropCell(source, cell, scope, { evaluateExpr: evaluate, run: runFn });
}

/** Why a value cannot replace the one a name holds, by its type or its length. Undefined when it can. */
function assignmentProblem(source: string, name: string, cell: MutableCell, value: Value): InterpretTuffError | undefined {
  const mismatch = mismatchInto(
    FILES.evaluate,
    source,
    echoInput(name),
    cell,
    value,
    "the name holds one type, and the new value has another.",
    `assign a value of type ${kindName(cell.kind)}, or declare a new name with let.`,
  );
  if (mismatch !== undefined) return mismatch;

  return lengthMismatchInto(
    FILES.evaluate,
    source,
    echoInput(name),
    cell,
    value,
    "an array's length is part of its type, so a value with another length cannot be stored in the name.",
    "assign an array with the same number of elements, or declare a new name with let.",
  );
}

/** Runs NAME = expression ; for a binding of its own, after checking that it is mutable and that the kinds and lengths match. */
function runAssign(
  source: string,
  stmt: AssignStatement,
  scope: Scope,
  evaluateExpr: EvaluateExpr = evaluate,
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
  if (isRefCell(binding.cell)) return runAssignRef(source, stmt, binding, scope, evaluateExpr);

  const value = evaluateExpr(source, stmt.value, scope);
  return value.andThen((valueValue) => {
    const problem = assignmentProblem(source, stmt.name, binding.cell, valueValue);
    if (problem !== undefined) return err(problem);

    // The old value is dropped before the new one is stored, unless a move has taken it out of the name.
    return (binding.owner?.moved === true ? ok(undefined) : dropCell(source, binding.cell, binding.owner?.scope ?? scope, { evaluateExpr: evaluate, run: runFn })).andThen(() => {
      storeInto(binding.cell, valueValue);
      // The new value is owned by the name too, since the name's kind has a drop, so the name holds it again.
      if (binding.owner !== undefined) binding.owner.moved = false;

      return ok(scope);
    });
  });
}

/** Where a run of statements is: the next one, and the scope it runs in. */
interface Position {
  readonly index: number;
  readonly scope: Scope;
}

/** Runs statements in order, threading the scope through each one. */
function runStatements(
  source: string,
  statements: readonly Statement[],
  scope: Scope,
): Result<Completion, InterpretTuffError> {
  return loopResults<Position, Completion, InterpretTuffError>({ index: 0, scope }, ({ index, scope: current }) => {
    const stmt = statements[index];
    if (stmt === undefined) return ok(done(carryOn(current)));

    return runStatement(source, stmt, current).map((next) => (next.yielded ? done(next) : goOn({ index: index + 1, scope: next.scope })));
  });
}

/** The value of a number or char literal. */
function evaluateLiteral(source: string, expr: LiteralExpr): Result<Value, InterpretTuffError> {
  const kind = typedLiteralKind(expr) ?? literalKind(expr.suffix);
  return fitKind(kind, expr.value, source).map((number) => ({ kind, value: number }));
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
  if (expr.kind === ExprKind.Literal) return evaluateLiteral(source, expr);
  if (expr.kind === ExprKind.Boolean) {
    return ok(booleanValue(expr.value));
  }
  if (expr.kind === ExprKind.Text) return ok(textValue(expr));
  if (expr.kind === ExprKind.Host) return evaluateHost(source, expr, scope);
  if (expr.kind === ExprKind.Void) return ok({ kind: ValueKind.Void, value: 0n });
  if (expr.kind === ExprKind.ThisScope) return thisValue(source, scope, expr.out === true);
  if (expr.kind === ExprKind.Identifier && expr.local === true) {
    const local = lookupLocal(source, scope, expr.name);
    return local.map((localValue) => valueOf(localValue.cell));
  }
  if (expr.kind === ExprKind.Identifier) {
    const binding = lookup(scope, expr.name);
    if (binding === undefined) {
      // A declared fn used as a value, such as add in let f = add;.
      const declared = lookupFunction(scope, expr.name);
      // A method value takes its drops from where it is read, which is after them.
      if (declared !== undefined) return ok(fnValueOf(declared, evaluate, declared.methodValue === true ? scope : declared.scope));

      return err(expr.alias ? aliasAsValue(FILES.evaluate, source, expr.name) : unknownName(FILES.evaluate, source, expr.name));
    }

    if (movedReads.has(expr) && binding.owner !== undefined) binding.owner.moved = true;

    return ok(valueOf(binding.cell));
  }
  if (expr.kind === ExprKind.Lambda) return ok(lambdaValue(expr, scope, evaluate));
  if (expr.kind === ExprKind.Deref) return evaluateDeref(source, expr, scope, evaluate);
  // A contract object is the reference it was made from: a call on it finds the method on the struct it refers to.
  if (expr.kind === ExprKind.ContractObject) return evaluate(source, expr.value, scope);
  if (expr.kind === ExprKind.Ref) return evaluateRef(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Block) {
    return runBlock(source, expr.statements, expr.result, childScope(scope), BLOCK_RUNNER).andThen((ran) => sizedValue(source, expr, ok(ran.value)));
  }

  if (expr.kind === ExprKind.If) {
    return evaluate(source, expr.condition, scope).andThen((condition) => conditionTruth(source, "if", condition).andThen((truth) => {
      const branch = truth ? expr.thenBranch : expr.elseBranch;
      return sizedValue(source, expr, evaluate(source, branch, scope));
    }));
  }

  if (expr.kind === ExprKind.Call) return evaluateCall(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Match) return sizedValue(source, expr, evaluateMatch(source, expr, scope, evaluate));
  if (expr.kind === ExprKind.Array) return expr.repeat === undefined ? evaluateArray(source, expr.elements, scope, evaluate, dropsReplaced(source, scope)) : evaluateRepeat(source, expr, expr.repeat, scope, evaluate);
  if (expr.kind === ExprKind.Index || expr.kind === ExprKind.Field) return evaluateAccess(source, expr, scope, evaluate, dropsReplaced(source, scope));
  if (expr.kind === ExprKind.Struct) return evaluateStruct(source, expr, scope, evaluate, dropsReplaced(source, scope));
  if (expr.kind === ExprKind.IsPattern) return runIsPattern(source, expr, scope, evaluate);
  if (expr.kind === ExprKind.Is) {
    const operand = evaluate(source, expr.operand, scope);
    return operand.andThen((operandValue) => {
      const matched = booleanValue(matchesType(operandValue, substitute(expr.type, scope.typeArgs)));
      // An operand that no place holds ends once it has been tested.
      const dropped = isFresh(expr.operand) ? dropsReplaced(source, scope)(toCell(operandValue)) : ok(undefined);
      return dropped.map(() => matched);
    });
  }

  if (expr.kind === ExprKind.Not) {
    return evaluate(source, expr.operand, scope).andThen((operand) => applyNot(source, operand));
  }

  const expansion = operatorExpansion(expr);
  if (expansion !== undefined) return evaluate(source, expansion, scope);

  const left = evaluate(source, expr.left, scope);
  return left.andThen((leftValue) => {
    if (shortCircuits(expr.op, leftValue)) return left;

    return evaluate(source, expr.right, scope).andThen((right) => {
      const same = compareText(source, expr.op, leftValue, right);
      if (same !== undefined) return same;

      return scalarOperands(source, expr.op, leftValue, right).andThen((operands) => applyBinary(source, expr.op, operands[0], operands[1]));
    });
  });
}

/** Keeps with a module's cell the modules that its methods call, which are the ones in scope where it is built. */
function linkModules(scope: Scope, cell: MutableCell): void {
  const { kind } = cell;
  if (typeof kind === "string" || !isStructKind(kind) || kind.struct.module !== true) return;

  const links = (kind.struct.methods ?? []).flatMap((method) => (method.modules ?? []).flatMap((touch): [string, Binding][] => {
    const found = touch.direct ? lookup(scope, touch.name) : undefined;
    return found === undefined ? [] : [[touch.name, found]];
  }));
  scope.run.links.set(cell, new Map(links));
}
