// Emits the JavaScript of statements. The expression emitter is passed in, so this module does not import it.
import { err, ok } from "../../diagnostics/result.ts";
import { adoptedKind } from "../semantics/adoption.ts";
import { assignmentProblem } from "../semantics/evaluate.ts";
import { conditionTruth, loopLimit, MAX_LOOP_ITERATIONS } from "../semantics/drop/run-control.ts";
import { spendStep, storeInto, toCell } from "../semantics/scope.ts";
import { isSizedKind, ValueKind } from "../semantics/types/kinds.ts";
import { booleanValue, fitKind, isTyped, type Value } from "../semantics/types/operate.ts";
import { annotate, kindOfType } from "../semantics/types/type-test.ts";
import { StatementKind, TypeKind, type AssignStatement, type Expr, type FnStatement, type IfStatement, type LetStatement, type Statement, type TypeExpr, type WhileStatement } from "../syntax/ast.ts";
import { emitOperation, emitReturn, freshName, type Emitter } from "./emitter.ts";
import type { Names } from "./names.ts";

export type EmitExpression = (emitter: Emitter, names: Names, expr: Expr) => string | undefined;

/** A type whose values the compiled code holds: a number, a boolean, a char, or Void. */
export function isScalarType(type: TypeExpr): boolean {
  return type.kind === TypeKind.Sized || type.kind === TypeKind.Bool || type.kind === TypeKind.Char || type.kind === TypeKind.Void;
}

/** Emits statements in order, each spending a step. Gives the names after them, or undefined when one is not compiled yet. */
export function emitStatements(emitter: Emitter, names: Names, statements: readonly Statement[], expression: EmitExpression): Names | undefined {
  let current = names;
  for (const stmt of statements) {
    emitStep(emitter);
    const next = emitStatement(emitter, current, stmt, expression);
    if (next === undefined) return undefined;

    current = next;
  }

  return current;
}

function emitStep(emitter: Emitter): void {
  const { source, scope } = emitter;
  // Every step that is not the last gives one shared result, so a long loop allocates nothing for its steps.
  const spentStep = ok({ kind: ValueKind.Void, value: 0n });
  emitOperation(emitter, () => {
    const spent = spendStep(source, scope);
    return spent === undefined ? spentStep : err(spent);
  });
}

function emitStatement(emitter: Emitter, names: Names, stmt: Statement, expression: EmitExpression): Names | undefined {
  if (stmt.kind === StatementKind.Let) return emitLet(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Assign) return emitAssign(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Expression) return expression(emitter, names, stmt.value) === undefined ? undefined : names;
  if (stmt.kind === StatementKind.Block) return emitScoped(emitter, names, stmt.statements, expression) ? names : undefined;
  if (stmt.kind === StatementKind.If) return emitIf(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.While) return emitWhile(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Fn) return emitFn(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Return) {
    const value = expression(emitter, names, stmt.value);
    if (value === undefined) return undefined;

    emitReturn(emitter, (given: Value) => ok(given), value);
    return names;
  }

  return undefined;
}

/** Emits statements in a scope of their own. False when one is not compiled yet. */
function emitScoped(emitter: Emitter, names: Names, statements: readonly Statement[], expression: EmitExpression): boolean {
  emitter.lines.push("{");
  const inner = emitStatements(emitter, names, statements, expression);
  emitter.lines.push("}");
  return inner !== undefined;
}

/** Emits a condition of keyword, and gives the JavaScript test of whether it holds. */
export function emitCondition(emitter: Emitter, names: Names, keyword: string, condition: Expr, expression: EmitExpression): string | undefined {
  const { source } = emitter;
  const value = expression(emitter, names, condition);
  if (value === undefined) return undefined;

  const truth = emitOperation(
    emitter,
    (given: Value) => {
      const holds = conditionTruth(source, keyword, given);
      return holds.ok ? ok(booleanValue(holds.value)) : holds;
    },
    value,
  );
  return `${truth}.value === 1n`;
}

function emitIf(emitter: Emitter, names: Names, stmt: IfStatement, expression: EmitExpression): Names | undefined {
  const holds = emitCondition(emitter, names, "if", stmt.condition, expression);
  if (holds === undefined) return undefined;

  emitter.lines.push(`if (${holds})`);
  if (!emitScoped(emitter, names, stmt.thenBranch, expression)) return undefined;

  emitter.lines.push("else");
  return emitScoped(emitter, names, stmt.elseBranch ?? [], expression) ? names : undefined;
}

function emitWhile(emitter: Emitter, names: Names, stmt: WhileStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  const runs = freshName(emitter, "n");
  emitter.lines.push(`let ${runs} = 0;`, "while (true) {");
  const holds = emitCondition(emitter, names, "while", stmt.condition, expression);
  if (holds === undefined) return undefined;

  emitter.lines.push(`if (!(${holds})) break;`, `if (${runs} === ${MAX_LOOP_ITERATIONS}) {`);
  emitReturn(emitter, () => err(loopLimit(source)));
  emitter.lines.push("}", `${runs} += 1;`);
  if (!emitScoped(emitter, names, stmt.body, expression)) return undefined;

  emitter.lines.push("}");
  return names;
}

/**
 * Emits a fn as a JavaScript function of no parameters: each call stores its arguments in the fn's slots. Its body sees the
 * names declared before it, never itself, so no fn is running twice and one slot per parameter is enough.
 */
function emitFn(emitter: Emitter, names: Names, stmt: FnStatement, expression: EmitExpression): Names | undefined {
  const plain = stmt.typeParams.length === 0 && stmt.drops === undefined && stmt.methodValue !== true && stmt.thisResult !== true;
  const scalar = stmt.params.every((param) => isScalarType(param.type)) && (stmt.returnType.kind === TypeKind.Inferred || isScalarType(stmt.returnType));
  if (!plain || !scalar) return undefined;

  const name = freshName(emitter, "f");
  const slots = stmt.params.map(() => emitter.slots.push(undefined) - 1);
  const variables = new Map(names.variables);
  for (const [index, param] of stmt.params.entries()) {
    const slot = slots[index];
    if (slot !== undefined) variables.set(param.name, { slot, mutable: false });
  }

  emitter.lines.push(`const ${name} = () => {`);
  const value = expression(emitter, { ...names, variables }, stmt.body);
  if (value === undefined) return undefined;

  emitReturn(emitter, (given: Value) => ok(given), value);
  emitter.lines.push("};");

  return { ...names, functions: new Map(names.functions).set(stmt.name, { name, slots, declared: stmt }) };
}

function emitLet(emitter: Emitter, names: Names, stmt: LetStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  const { annotation } = stmt;
  if (annotation !== undefined && !isScalarType(annotation)) return undefined;

  // The sized type a plain-number let takes, as the checker found. A type parameter is taken only in a generic fn.
  const sized = adoptedKind(stmt);
  if (sized !== undefined && typeof sized !== "string") return undefined;

  const value = expression(emitter, names, stmt.value);
  if (value === undefined) return undefined;

  const slot = emitter.slots.push(undefined) - 1;
  emitOperation(
    emitter,
    (given: Value) => {
      const adopted = annotation === undefined && sized !== undefined && isSizedKind(sized) && isTyped(given) && given.kind === ValueKind.Number;
      const fit = adopted ? fitKind(sized, given.value, source) : undefined;
      if (fit !== undefined && !fit.ok) return fit;

      const typed = fit === undefined || sized === undefined ? given : { kind: sized, value: fit.value };
      const annotated = annotation === undefined ? ok(typed) : annotate(source, annotation, typed);
      if (!annotated.ok) return annotated;

      emitter.slots[slot] = toCell(annotated.value, annotation === undefined ? undefined : kindOfType(annotation));
      return annotated;
    },
    value,
  );

  return { ...names, variables: new Map(names.variables).set(stmt.name, { slot, mutable: stmt.mutable }) };
}

function emitAssign(emitter: Emitter, names: Names, stmt: AssignStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  const variable = names.variables.get(stmt.name);
  // The interpreter reports an unknown or immutable name only when the assignment runs.
  if (variable === undefined || !variable.mutable) return undefined;

  const value = expression(emitter, names, stmt.value);
  if (value === undefined) return undefined;

  emitOperation(
    emitter,
    (given: Value) => {
      const cell = emitter.slots[variable.slot];
      // The let of a variable runs before every use of its name, so the slot holds a cell.
      if (cell === undefined) return ok(given);

      const problem = assignmentProblem(source, stmt.name, cell, given);
      if (problem !== undefined) return err(problem);

      storeInto(cell, given);
      return ok(given);
    },
    value,
  );

  return names;
}
