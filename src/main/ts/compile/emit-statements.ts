// Emits the JavaScript of statements. The expression emitter is passed in, so this module does not import it.
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import type { InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { adoptedKind } from "../core/semantics/adoption.ts";
import { runAssignElement } from "../core/semantics/arrays/assign-element.ts";
import { runAssignDeref } from "../core/semantics/arrays/references.ts";
import { runAssign } from "../core/semantics/evaluate.ts";
import { conditionTruth, loopLimit, MAX_LOOP_ITERATIONS, notIterable } from "../core/semantics/drop/run-control.ts";
import { spendStep, toCell, valueOf } from "../core/semantics/scope.ts";
import { isArrayKind, isParamKind, isSizedKind, ValueKind, type Kind } from "../core/semantics/types/kinds.ts";
import { booleanValue, fitKind, isElements, isRefValue, isTyped, type Value } from "../core/semantics/types/operate.ts";
import { RETURNING } from "../core/semantics/types/returning.ts";
import { annotate, kindOfType } from "../core/semantics/types/type-test.ts";
import { indexesOf } from "../core/syntax/access.ts";
import { ExprKind, StatementKind, TypeKind, type AssignDerefStatement, type AssignElementStatement, type AssignStatement, type Expr, type FnStatement, type ForStatement, type IfStatement, type LetStatement, type ReturnStatement, type Statement, type WhileStatement, type YieldStatement, type NamespaceStatement, type TypeExpr, type ExpressionStatement } from "../core/syntax/ast.ts";
import { emitAnnotatedArray, emitLibrary, viewOf } from "./emit-library.ts";
import type { EvaluateExpr } from "../core/semantics/arrays/evaluate-array.ts";
import { substitute } from "../core/syntax/types/instantiate.ts";
import { eqStructOf, structEqKey } from "../core/semantics/struct-equality.ts";
import { declaredNames, lastUse } from "../core/semantics/drop/last-use.ts";
import { VOID_RESULT } from "../core/semantics/drop/run-control.ts";
import { droppedBy } from "../core/semantics/types/drop-keys.ts";
import { isPlace, isTemporary } from "../core/syntax/access.ts";
import { dropsReplaced, emitDrops, ownerOf } from "./drops/emit-drops.ts";
import { exportedMembers } from "../core/semantics/export-members.ts";
import { emitMethods } from "./calls/emit-methods.ts";
import { emitLetPattern } from "./emit-patterns.ts";
import { sizedValue } from "../core/semantics/matching/joined.ts";
import { emitOperation, emitReturn, emitStep, freshName, type Emitter } from "./emitter.ts";
import type { EmitExpression, Names } from "./names.ts";
import { isValueType } from "./value-types.ts";

/** The names after the statements of a block, and the slots whose values the block drops once its result is taken. */
export interface Emitted {
  readonly names: Names;
  readonly closing: readonly number[];
}

/**
 * Emits statements in order, each spending a step, and the drop of each value after the last statement that refers to its
 * name. result is the value of the block, which is absent for statements that are no block. Undefined when a statement is
 * not compiled yet.
 */
export function emitStatements(emitter: Emitter, names: Names, statements: readonly Statement[], result: Expr | undefined, expression: EmitExpression): Emitted | undefined {
  let current = names;
  const due = new Map<number, number[]>();
  for (const [index, stmt] of statements.entries()) {
    emitStep(emitter);
    const next = emitStatement(emitter, current, stmt, expression);
    if (next === undefined) return undefined;

    current = next;
    for (const name of result === undefined ? [] : declaredNames(stmt)) {
      const slot = current.variables.get(name)?.slot;
      if (slot === undefined || result === undefined) continue;

      const last = lastUse(name, statements, index, result);
      due.set(last, [...(due.get(last) ?? []), slot]);
      current = { ...current, pending: [...(current.pending ?? []), slot] };
    }

    emitDrops(emitter, current, due.get(index) ?? []);
  }

  return { names: current, closing: due.get(statements.length) ?? [] };
}

function emitStatement(emitter: Emitter, names: Names, stmt: Statement, expression: EmitExpression): Names | undefined {
  if (stmt.kind === StatementKind.Let) return emitLet(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Assign) return emitAssign(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Expression) return emitExpressionStatement(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Block) return emitScoped(emitter, names, stmt.statements, expression) ? names : undefined;
  if (stmt.kind === StatementKind.If) return emitIf(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.While) return emitWhile(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Fn) return emitFn(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Return) return emitReturnStatement(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.For) return emitFor(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.AssignElement) return emitAssignElement(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.AssignDeref) return emitAssignDeref(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.LetPattern) return emitLetPattern(emitter, names, stmt, expression);
  // An out fn is a method, whose body was compiled where the fn that holds it was declared.
  if (stmt.kind === StatementKind.OutFn) return names;
  // A satisfies declaration is for the checker, and the run does nothing for it.
  if (stmt.kind === StatementKind.Satisfies) return names;
  if (stmt.kind === StatementKind.Namespace) return emitNamespace(emitter, names, stmt, expression);
  if (stmt.kind === StatementKind.Yield) return emitYield(emitter, names, stmt, expression);

  return undefined;
}

/** A value that no name takes ends with its statement. */
function emitExpressionStatement(emitter: Emitter, names: Names, stmt: ExpressionStatement, expression: EmitExpression): Names | undefined {
  const value = expression(emitter, names, stmt.value);
  if (value === undefined) return undefined;
  if (!emitter.hasDrops || isPlace(stmt.value)) return names;

  const drop = dropsReplaced(emitter, names);
  emitOperation(emitter, (given: Value) => done(drop(toCell(given))), value);
  return names;
}

/** A statement the library ran, as the Void value the compiled code carries on with. */
function done(ran: Result<unknown, InterpretTuffError>): Result<Value, InterpretTuffError> {
  return ran.ok ? ok({ kind: ValueKind.Void, value: 0n }) : ran;
}

/** Emits statements in a scope of their own. False when one is not compiled yet. */
function emitScoped(emitter: Emitter, names: Names, statements: readonly Statement[], expression: EmitExpression): boolean {
  emitter.lines.push("{");
  const inner = emitStatements(emitter, names, statements, VOID_RESULT, expression);
  if (inner !== undefined) emitDrops(emitter, names, inner.closing);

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
  const values = stmt.params.every((param) => isValueType(param.type)) && (stmt.returnType.kind === TypeKind.Inferred || isValueType(stmt.returnType));
  if (!values) return undefined;

  const name = freshName(emitter, "f");
  const slots = stmt.params.map(() => emitter.slots.push(undefined) - 1);
  const variables = new Map(names.variables);
  for (const [index, param] of stmt.params.entries()) {
    const slot = slots[index];
    if (slot !== undefined) variables.set(param.name, { slot, mutable: false, out: param.out });
  }

  if (stmt.thisResult === true && (stmt.returnType.kind !== TypeKind.Struct || !emitMethods(emitter, stmt.returnType, expression))) return undefined;

  emitter.lines.push(`const ${name} = () => {`);
  const body = { ...names, variables, outer: names.variables, yieldsTo: undefined, pending: [], yieldDepth: 0 };
  const value = expression(emitter, body, stmt.body);
  if (value === undefined) return undefined;

  emitReturn(emitter, (given: Value) => ok(given), value);
  emitter.lines.push("};");

  // A drop also runs where a value it covers ends.
  const drops = droppedBy(stmt) === undefined ? names.drops : [...(names.drops ?? []), { stmt, variables: names.variables, functions: names.functions }];
  if (droppedBy(stmt) !== undefined || stmt.drops !== undefined) emitter.dropBodies.add(stmt.body);

  const compiled = { name, slots, declared: stmt, names: { ...names, drops } };
  const functions = new Map(names.functions).set(stmt.name, compiled);
  // An eq of a struct is also what == on that struct calls.
  const struct = eqStructOf(stmt.name, stmt.params, stmt.typeParams);
  if (struct !== undefined) functions.set(structEqKey(struct), compiled);

  return { ...names, functions, drops };
}

function emitAssign(emitter: Emitter, names: Names, stmt: AssignStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  // A mutable name takes a value computed ahead of the assignment, which spares a long loop a library call on every run.
  if (names.variables.get(stmt.name)?.mutable === true) return emitStore(emitter, names, stmt, expression);

  const run = emitLibrary(emitter, names, { parts: [stmt.value], reads: [stmt.name], run: (evaluate, scope) => done(runAssign(source, stmt, scope, evaluate)) }, expression);
  return run === undefined ? undefined : names;
}

function emitStore(emitter: Emitter, names: Names, stmt: AssignStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  const value = expression(emitter, names, stmt.value);
  if (value === undefined) return undefined;

  const view = viewOf(emitter, names, [stmt.name]);
  let given: Value = { kind: ValueKind.Void, value: 0n };
  const taken: EvaluateExpr = () => ok(given);
  emitOperation(
    emitter,
    (held: Value) => {
      given = held;
      return done(runAssign(source, stmt, view(), taken));
    },
    value,
  );
  return names;
}

function emitAssignElement(emitter: Emitter, names: Names, stmt: AssignElementStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  const parts = [...indexesOf(stmt.path), stmt.value];

  const run = emitLibrary(emitter, names, { parts, reads: [stmt.name], run: (evaluate, scope) => done(runAssignElement(source, stmt, scope, evaluate, dropsReplaced(emitter, names))) }, expression);
  return run === undefined ? undefined : names;
}

function emitAssignDeref(emitter: Emitter, names: Names, stmt: AssignDerefStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  const run = emitLibrary(emitter, names, { parts: [stmt.target, stmt.value], reads: [], run: (evaluate, scope) => done(runAssignDeref(source, stmt, scope, evaluate, dropsReplaced(emitter, names))) }, expression);
  return run === undefined ? undefined : names;
}

function emitReturnStatement(emitter: Emitter, names: Names, stmt: ReturnStatement, expression: EmitExpression): Names | undefined {
  const value = expression(emitter, names, stmt.value);
  if (value === undefined) return undefined;

  emitDrops(emitter, names, names.pending ?? []);
  emitReturn(
    emitter,
    (given: Value) => {
      emitter.returned = given;
      return err(RETURNING);
    },
    value,
  );
  return names;
}

/** Emits the statements of a namespace, and adds each member it exports to the names around it, under its path. */
function emitNamespace(emitter: Emitter, names: Names, stmt: NamespaceStatement, expression: EmitExpression): Names | undefined {
  // No braces: the JavaScript names are the compiler's own, and the exported fns are called from outside.
  const emitted = emitStatements(emitter, { ...names, yieldsTo: undefined }, stmt.statements, undefined, expression);
  if (emitted === undefined) return undefined;

  const inner = emitted.names;

  const functions = new Map(names.functions);
  const variables = new Map(names.variables);
  for (const member of exportedMembers(stmt)) {
    const fn = member.isFn ? inner.functions.get(member.name) : undefined;
    const variable = member.isFn ? undefined : inner.variables.get(member.name);
    if (fn !== undefined) functions.set(member.path, fn);
    if (variable !== undefined) variables.set(member.path, variable);
  }

  return { ...names, functions, variables };
}

function emitYield(emitter: Emitter, names: Names, stmt: YieldStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  const value = expression(emitter, names, stmt.value);
  if (value === undefined || names.yieldsTo === undefined) return undefined;

  const sized = emitOperation(emitter, (given: Value) => sizedValue(source, stmt.value, ok(given)), value);
  emitDrops(emitter, names, (names.pending ?? []).slice(names.yieldDepth ?? 0));
  emitter.lines.push(`${names.yieldsTo} = ${sized};`, `break b${names.yieldsTo};`);
  return names;
}

/** Emits a for loop: the elements are taken once, and each run binds the next one in a slot and spends a step. */
function emitFor(emitter: Emitter, names: Names, stmt: ForStatement, expression: EmitExpression): Names | undefined {
  const { source, scope } = emitter;
  const iterable = expression(emitter, names, stmt.iterable);
  if (iterable === undefined) return undefined;

  const slot = emitter.slots.push(undefined) - 1;
  let elements: readonly Value[] = [];
  let element: Kind = ValueKind.Number;
  const count = emitOperation(
    emitter,
    (held: Value) => {
      const array = isRefValue(held) ? valueOf(held.target) : held;
      if (!isElements(array) || !isArrayKind(array.kind)) return err(notIterable(source));

      elements = array.elements;
      element = array.kind.element;
      return ok({ kind: ValueKind.USize, value: BigInt(elements.length) });
    },
    iterable,
  );

  const index = freshName(emitter, "n");
  emitter.lines.push(`for (let ${index} = 0n; ${index} < ${count}.value; ${index} += 1n) {`);
  emitOperation(
    emitter,
    (position: Value) => {
      const spent = spendStep(source, scope);
      const value = isTyped(position) ? elements[Number(position.value)] : undefined;
      if (spent !== undefined) return err(spent);
      if (value === undefined) return ok(position);

      emitter.slots[slot] = toCell(value, element);
      return ok(position);
    },
    `{ kind: ${JSON.stringify(ValueKind.Number)}, value: ${index} }`,
  );
  const variables = new Map(names.variables).set(stmt.name, { slot, mutable: false });
  // A temporary array ends with the loop, and also when a return or a yield leaves the loop early.
  const temporary = emitter.hasDrops && isTemporary(stmt.iterable);
  const pending = temporary ? [...(names.pending ?? []), iterable] : names.pending;
  if (!emitScoped(emitter, { ...names, variables, pending }, stmt.body, expression)) return undefined;

  emitter.lines.push("}");
  if (temporary) {
    const drop = dropsReplaced(emitter, names);
    emitOperation(emitter, (held: Value) => done(drop(toCell(held))), iterable);
  }

  return names;
}

/** The number kind that a type argument gives, or undefined when it gives none. */
function argumentKind(argument: TypeExpr | undefined): ValueKind | undefined {
  const kind = argument === undefined ? undefined : kindOfType(argument);
  return typeof kind === "string" ? kind : undefined;
}

/** The names of let and the values it binds. */
function emitLet(emitter: Emitter, names: Names, stmt: LetStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  const { annotation } = stmt;
  if (annotation !== undefined && !isValueType(annotation)) return undefined;

  // The sized type a plain-number let takes, as the checker found. A type parameter stands for the type of the running call.
  const adopted = adoptedKind(stmt);

  const value = annotation?.kind === TypeKind.Array && stmt.value.kind === ExprKind.Array && stmt.value.repeat === undefined
    ? emitAnnotatedArray(emitter, names, stmt.value.elements, annotation, expression)
    : expression(emitter, names, stmt.value);
  if (value === undefined) return undefined;

  const slot = emitter.slots.push(undefined) - 1;
  emitOperation(
    emitter,
    (given: Value) => {
      const sized = adopted === undefined || !isParamKind(adopted) ? adopted : argumentKind(emitter.typeArgs.get(adopted.param));
      const takes = annotation === undefined && sized !== undefined && isSizedKind(sized) && isTyped(given) && given.kind === ValueKind.Number;
      const fit = takes ? fitKind(sized, given.value, source) : undefined;
      if (fit !== undefined && !fit.ok) return fit;

      const typed = fit === undefined || sized === undefined ? given : { kind: sized, value: fit.value };
      const type = annotation === undefined ? undefined : substitute(annotation, emitter.typeArgs);
      const annotated = type === undefined ? ok(typed) : annotate(source, type, typed);
      if (!annotated.ok) return annotated;

      emitter.slots[slot] = toCell(annotated.value, type === undefined ? undefined : kindOfType(type));
      if (emitter.hasDrops) emitter.owners[slot] = ownerOf(emitter, names, annotated.value);

      return annotated;
    },
    value,
  );

  return { ...names, variables: new Map(names.variables).set(stmt.name, { slot, mutable: stmt.mutable, out: stmt.out, hidden: stmt.captured }) };
}
