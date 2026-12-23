import { droppedBy, structDropKey } from "./types/drop-keys.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { tokenize, TokenKind } from "../syntax/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Expr, type FnParam, type FnStatement, type ReturnTypeExpr, type TypeExpr } from "../syntax/ast.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import { eqStructOf, structEqKey } from "./struct-equality.ts";
import type { Bindings } from "../syntax/types/instantiate.ts";
import { acceptsKind, aKind, compatibleKinds, isArrayKind, isSliceKind, isScalarKind, isSizedKind, isStructKind, isUnionKind, sameKind, ValueKind, type Kind } from "./types/kinds.ts";
import { annotate, kindOfType } from "./types/type-test.ts";
import { sameChain, storedChain } from "../syntax/types/owned-chain.ts";
import { ownedChainOf, withOwnedChain } from "./types/kinds.ts";
import { fitKind, isElements, isFnValue, isRefValue, isTyped, type AggregateCell, type FnCell, type MutableCell, type RefCell, type ScalarCell, type Value } from "./types/operate.ts";
import type { Holder } from "./types/refinement/refinement.ts";

export type { MutableCell, ScalarCell, AggregateCell, RefCell };

export function isScalarCell(cell: MutableCell): cell is ScalarCell {
  return isScalarKind(cell.kind);
}

export function isAggregateCell(cell: MutableCell): cell is AggregateCell {
  return "elements" in cell;
}

/** Whether a cell holds a function value. */
export function isFnCell(cell: MutableCell): cell is FnCell {
  return "call" in cell;
}

export function isRefCell(cell: MutableCell): cell is RefCell {
  return "target" in cell;
}

/** A new cell that holds a copy of value. */
export function toCell(value: Value, declared?: Kind): MutableCell {
  if (isTyped(value)) {
    return declared !== undefined && isUnionKind(declared)
      ? { kind: value.kind, value: value.value, union: declared }
      : { kind: value.kind, value: value.value };
  }
  if (isRefValue(value)) return { kind: value.kind, target: value.target };
  if (isFnValue(value)) return { kind: value.kind, call: value.call };

  const elements = value.elements.map((element, index) => toCell(element, elementKind(value.kind, index)));

  return { kind: value.kind, elements, slot: ownedChainOf(declared ?? value.kind) };
}

/** The declared kind of an element or field of an array or struct, which a union can give. */
function elementKind(kind: Kind, index: number): Kind | undefined {
  if (isArrayKind(kind)) return kind.element;
  if (isStructKind(kind)) {
    const field = kind.struct.fields[index];
    return field === undefined ? undefined : kindOfType(field.type);
  }

  return undefined;
}

/** The kind a cell was declared with: its union when it has one, otherwise its own kind. */
export function declaredKind(cell: MutableCell): Kind {
  return isScalarCell(cell) && cell.union !== undefined ? cell.union : cell.kind;
}

/** A copy of the value that a cell holds, so later changes to the cell do not change it. */
/**
 * Annotates a value given to a parameter or a receiver. A shared reference to an array, given a sized element type, points at a
 * converted copy, so each plain-number element reads with its sized type, and an element that does not fit is an error.
 */
export function annotateArgument(source: string, type: TypeExpr, value: Value, holder: Holder): Result<Value, InterpretTuffError> {
  if (type.kind !== TypeKind.Ref || type.writable || type.referent.kind !== TypeKind.Array || !isRefValue(value)) return annotate(source, type, value, holder);

  const converted = annotate(source, type.referent, valueOf(value.target));
  if (!converted.ok) return converted;

  return ok({ kind: value.kind, target: toCell(converted.value) });
}

export function valueOf(cell: MutableCell): Value {
  if (isScalarCell(cell)) return { kind: cell.kind, value: cell.value };
  if (isRefCell(cell)) return { kind: cell.kind, target: cell.target };
  if (isFnCell(cell)) return { kind: cell.kind, call: cell.call };

  return { kind: cell.kind, elements: cell.elements.map(valueOf) };
}

/** The problem with storing a plain number in a sized cell when it does not fit the cell's type. */
function fitsCell(source: string, declared: Kind, value: Value): InterpretTuffError | undefined {
  if (!isTyped(value) || value.kind !== ValueKind.Number || typeof declared !== "string" || !isSizedKind(declared)) return undefined;

  const fit = fitKind(declared, value.value, source);
  return fit.ok ? undefined : fit.error;
}

/**
 * Stores value into cell in place, so every binding and reference that shares
 * the cell sees the new value. The caller has checked that the kinds match.
 */
export function storeInto(cell: MutableCell, value: Value): void {
  if (isScalarCell(cell) && isTyped(value)) {
    cell.value = value.value;
    cell.kind = value.kind === ValueKind.Number && cell.union === undefined && isSizedKind(cell.kind) ? cell.kind : value.kind;
    return;
  }
  if (isRefCell(cell) && isRefValue(value)) {
    cell.target = value.target;
    return;
  }
  if (isFnCell(cell) && isFnValue(value)) {
    cell.kind = value.kind;
    cell.call = value.call;
  }
  if (isAggregateCell(cell) && isElements(value)) {
    cell.gone = false;
    const chain = ownedChainOf(value.kind);
    const stored = storedChain(cell.slot, chain);
    // The value keeps its own kind, with the drop it was given, unless the place makes it a more specific owned type.
    if (chain !== undefined || ownedChainOf(cell.kind) !== undefined) cell.kind = sameChain(stored, chain) ? value.kind : withOwnedChain(value.kind, stored);

    cell.elements.splice(0, cell.elements.length, ...value.elements.map((element, index) => toCell(element, elementKind(cell.kind, index))));
  }
}

/** A name and its storage. Only a mutable binding may be assigned after its let. */
export interface Binding {
  readonly mutable: boolean;
  /** Set for a let that is a private field of the struct its fn returns. */
  readonly hidden?: boolean;
  readonly cell: MutableCell;
  /** True for out let: the name is a field of the struct that a fn's bare this returns. */
  readonly out?: boolean;
  /** Set when the name owns a struct or array value, whose drop, if it has one, runs once, after the last use of the name. */
  readonly owner?: DropOwner;
}

/**
 * The owner of a struct or array value, which drops it if it has a drop. moved is set when the value is moved out of its name,
 * so the name does not drop it. scope is where the name was declared, which decides the drops it sees.
 */
export interface DropOwner {
  moved: boolean;
  /** Set for a parameter of a fn named after drop, which drops what its value holds but not the value itself. */
  readonly shallow?: boolean;
  readonly scope: Scope;
}

/** The most statements one program may run. Every scope of the program draws on the same budget. */
export const MAX_PROGRAM_STEPS = 1_000_000;

/** The host functions a run may call, by the name of the extern fn that calls each one. */
export type HostFns = Readonly<Record<string, (...args: readonly unknown[]) => unknown>>;

/** One call of an extern fn as the interpreter ran it, which the compiled run replays, so a host function runs once. */
export interface HostRecord {
  readonly name: string;
  /** The arguments as JSON, or undefined when they could not all be given to the host. */
  readonly args: string | undefined;
  /** The steps the call spent, converting its result. */
  readonly spent: number;
  readonly result: Result<Value, InterpretTuffError>;
}

/** The statement runs left for one program, where running a statement uses one, and what else its scopes share. */
export interface StepBudget {
  remaining: number;
  /** The host functions of the run, which every scope of the run shares through its budget. */
  readonly hosts: HostFns;
  /** Where the calls of extern fns are recorded, when the run is to be replayed. */
  hostLog?: HostRecord[];
  /** The calls of extern fns to replay in place of running the hosts, set for the run of compiled code. */
  replay?: HostRecord[];
  /** The calls running now, which a run stops at a fixed depth. */
  depth: number;
  /** The drop of each owned type declared so far, by its chain entry. A value may reach a fn that its drop was declared after. */
  readonly drops: Map<string, FunctionDef>;
  /** The bodies of the fns named after drop. Such a fn ends the value it takes, so its parameters are not dropped. */
  readonly consumers: Set<Expr>;
}

/** A declared fn: what a call needs to run its body. scope is the scope the fn was declared in. */
export interface FunctionDef {
  readonly typeParams: readonly string[];
  readonly params: readonly FnParam[];
  readonly returnType: ReturnTypeExpr;
  readonly body: Expr;
  readonly scope: Scope;
  /** True for a fn without a return type, whose returnType is the placeholder of the struct it returns. */
  readonly thisResult?: boolean;
  /** Set for the fn of a method value. */
  readonly methodValue?: boolean;
}

/**
 * Bindings and functions visible at one nesting level, plus the scope they are nested in. typeArgs
 * gives each type parameter in force here its argument, so a body sees the types of its own call.
 */
export interface Scope {
  readonly parent: Scope | undefined;
  readonly bindings: ReadonlyMap<string, Binding>;
  readonly functions: ReadonlyMap<string, FunctionDef>;
  readonly typeArgs: Bindings;
  readonly budget: StepBudget;
  /** Set on the scope of a fn call, which holds its parameters. A bare this stops there. */
  readonly fnScope?: boolean;
  /** Set on the scope of a fn call, where a return leaves its value. Nested scopes share it. */
  readonly returns?: ReturnSlot;
}

/** Where a return leaves its value for the fn call that holds the return. */
export interface ReturnSlot {
  value: Value | undefined;
}

export function rootScope(hosts: HostFns = {}): Scope {
  return {
    parent: undefined,
    bindings: new Map(),
    functions: new Map(),
    typeArgs: new Map(),
    budget: { remaining: MAX_PROGRAM_STEPS, depth: 0, hosts, drops: new Map(), consumers: new Set() },
  };
}

/** A new scope nested in parent, with no names of its own. It draws on the same step budget and type arguments. */
export function childScope(parent: Scope): Scope {
  return { parent, bindings: new Map(), functions: new Map(), typeArgs: parent.typeArgs, budget: parent.budget, returns: parent.returns };
}

/** The nearest function of this name in the nearest fn's scope, or in the root outside any fn. */
export function lookupLocalFunction(scope: Scope, name: string): FunctionDef | undefined {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    const declared = current.functions.get(name);
    if (declared !== undefined) return declared;
    if (current.fnScope === true) break;

    current = current.parent;
  }

  return undefined;
}

/** The nearest function of this name, looking outward from scope. */
export function lookupFunction(scope: Scope, name: string): FunctionDef | undefined {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    const declared = current.functions.get(name);
    if (declared !== undefined) return declared;

    current = current.parent;
  }

  return undefined;
}

/** Uses one statement run or call from the program's budget. Stops with a loop-limit diagnostic when none is left. */
export function spendStep(source: string, scope: Scope): InterpretTuffError | undefined {
  if (scope.budget.remaining === 0) {
    return interpretError(
      InterpretTuffReason.LoopLimit,
      FILES.evaluate,
      echoInput(source),
      `the program ran more than ${MAX_PROGRAM_STEPS} statements and calls in total, so it was stopped`,
      "each statement and call uses one step of a fixed budget, so a program cannot run forever.",
      `reduce the nesting, the bounds of the loops, or the calls so the program runs fewer steps.`,
    );
  }

  scope.budget.remaining -= 1;
  return undefined;
}

export function lookup(scope: Scope, name: string): Binding | undefined {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) return binding;

    current = current.parent;
  }

  return undefined;
}

/** Builds the error for an assignment to a name declared without mut. */
export function immutableName(file: string, source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    file,
    echoInput(source),
    `"${echoInput(name)}" was declared without mut`,
    "a name declared without mut is assigned only once, at its let, and this is a later assignment.",
    `declare it as let mut ${echoInput(name)} = ...; to allow assignment.`,
  );
}

/** Whether the source declares a namespace of this name, as its tokens read: a comment or a word inside one does not. */
function declaresNamespace(source: string, name: string): boolean {
  const tokens = tokenize(source);
  if (!tokens.ok) return false;

  const found = tokens.value;
  return found.some((token, index) => {
    const next = found[index + 1];
    return token.kind === TokenKind.Identifier && token.text === "namespace" && next?.kind === TokenKind.Identifier && next.text === name;
  });
}

/** Builds an unknown-identifier error for a name that is not in scope. */
export function unknownName(file: string, source: string, name: string): InterpretTuffError {
  // A name that the source declares as a namespace holds no value, so the fix is a member of it.
  const namespace = declaresNamespace(source, name);
  const fix = namespace
    ? `${echoInput(name)} is a namespace, so call one of its members with ${echoInput(name)}::member(...) instead of the name alone`
    : `declare "${echoInput(name)}" with let before using it, such as let ${echoInput(name)} = 1;`;
  const why = namespace
    ? "a namespace is not a value, so its name alone is never read, and a member is reached by its path."
    : "a name is read only where a let or a parameter of that name is in scope, and none is here.";

  return interpretError(
    InterpretTuffReason.UnknownIdentifier,
    file,
    echoInput(source),
    `no binding named "${echoInput(name)}" is in scope`,
    why,
    fix,
  );
}

/** The error when an alias name is read as a value. An alias names a type, so it has no value. */
export function aliasAsValue(file: string, source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.UnknownIdentifier,
    file,
    echoInput(source),
    `"${echoInput(name)}" is a type alias, which names a type and not a value, and no binding of that name is in scope`,
    "an alias stands for a type, so reading it as a value needs a binding of its own name.",
    `use "${echoInput(name)}" only after a ":" in a let, parameter, return, or field, and read a variable with a name of its own.`,
  );
}

/**
 * The error when a value's type is not the type of the cell it would be stored
 * into, or undefined when they match. target names the place in the message.
 */
export function mismatchInto(
  file: string,
  source: string,
  target: string,
  cell: MutableCell,
  value: Value,
  why: string,
  fix: string,
): InterpretTuffError | undefined {
  // A plain number takes the sized type of a cell with one type, as a let annotation does, and must fit it.
  const declared = declaredKind(cell);
  const plain = isScalarCell(cell) && cell.union === undefined && compatibleKinds(declared, value.kind);
  if (acceptsKind(declared, value.kind) || plain) return fitsCell(source, declared, value);

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    file,
    echoInput(source),
    `${target} holds ${aKind(declaredKind(cell))}, but the new value is ${aKind(value.kind)}`,
    why,
    fix,
  );
}

/**
 * The lengths that differ between a cell and a value, at the top or at the same position
 * in a nested array, or undefined when every position has the same length. The first
 * difference found is returned as [length in the cell, length in the value].
 */
function firstLengthMismatch(cell: MutableCell, value: Value): readonly [number, number] | undefined {
  // A reference to a slice has no length of its own, so the array it points to may have another one.
  if (isRefCell(cell) && isSliceKind(cell.kind.referent)) return undefined;
  if (isRefCell(cell) && isRefValue(value)) return firstLengthMismatch(cell.target, valueOf(value.target));
  if (!isAggregateCell(cell) || !isElements(value)) return undefined;
  if (cell.elements.length !== value.elements.length) return [cell.elements.length, value.elements.length];

  for (const [index, element] of cell.elements.entries()) {
    const other = value.elements[index];
    const found = other === undefined ? undefined : firstLengthMismatch(element, other);
    if (found !== undefined) return found;
  }

  return undefined;
}

/**
 * The error for storing a value whose arrays have other lengths than the cell's, or undefined
 * when they match. The static check catches the cases where both lengths are known before
 * running; this one catches the rest, such as a value read through a reference.
 */
export function lengthMismatchInto(
  file: string,
  source: string,
  target: string,
  cell: MutableCell,
  value: Value,
  why: string,
  fix: string,
): InterpretTuffError | undefined {
  const found = firstLengthMismatch(cell, value);
  if (found === undefined) return undefined;

  const [have, got] = found;
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    file,
    echoInput(source),
    `${target} has ${have} elements where the new value has ${got}`,
    why,
    fix,
  );
}

/** Builds a reference-misuse error for a reference used where a number or a plain name is needed. */
export function misuse(
  file: string,
  source: string,
  cause: string,
  why: string,
  fix: string,
): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ReferenceMisuse,
    file,
    echoInput(source),
    cause,
    why,
    fix,
  );
}

/** Records the drop of an owned type for the run, and that the fn it calls ends the value it takes. */
function registerOwnedDrop(scope: Scope, owned: string, body: Expr, definition: FunctionDef): void {
  scope.budget.drops.set(owned, definition);
  const statement = body.kind === ExprKind.Block ? body.statements[0] : undefined;
  const call = statement?.kind === StatementKind.Expression ? statement.value : undefined;
  const called = call?.kind === ExprKind.Call ? lookupFunction(scope, call.name) : undefined;
  if (called !== undefined) scope.budget.consumers.add(called.body);
}

/**
 * The scope after a declaration. The function keeps the scope from before the declaration,
 * so its body sees the names declared earlier and never itself.
 */
export function declareFunction(stmt: FnStatement, scope: Scope): Scope {
  const struct = eqStructOf(stmt.name, stmt.params, stmt.typeParams);
  const dropped = droppedBy(stmt);
  const definition = {
    typeParams: stmt.typeParams,
    params: stmt.params,
    returnType: stmt.returnType,
    body: stmt.body,
    scope,
    thisResult: stmt.thisResult === true,
    methodValue: stmt.methodValue,
  };
  const functions = new Map(scope.functions).set(stmt.name, definition);
  if (struct !== undefined) functions.set(structEqKey(struct), definition);
  if (dropped !== undefined && stmt.drops === undefined) functions.set(structDropKey(dropped), definition);
  if (stmt.drops !== undefined) registerOwnedDrop(scope, stmt.drops, stmt.body, definition);

  return { ...scope, functions };
}
