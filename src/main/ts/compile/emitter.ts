// What the compiler builds as it goes: the lines of JavaScript, and the typed operations they call. The JavaScript holds only
// names the compiler makes and calls of those operations, so no text of the source or of a caller ever becomes code.
import type { InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import type { Expr, FnStatement } from "../core/syntax/ast.ts";
import type { Bindings } from "../core/syntax/types/instantiate.ts";
import { rootScope, spendStep, type DropOwner, type HostFns, type HostRecord, type MutableCell, type Scope } from "../core/semantics/scope.ts";
import { ValueKind } from "../core/semantics/types/kinds.ts";
import type { Value } from "../core/semantics/types/operate.ts";

/** One step of the compiled program on values, such as an addition. */
export type Operation = (...values: Value[]) => Result<Value, InterpretTuffError>;

/** One call of a compiled fn: it stores the arguments, runs body, and gives the fn's result. */
export type Call = (body: () => Result<Value, InterpretTuffError>, ...args: Value[]) => Result<Value, InterpretTuffError>;

/** A call of the runtime library with the parts of a construct, each a function that runs when the library asks for it. */
export type Library = (...parts: (() => Result<Value, InterpretTuffError>)[]) => Result<Value, InterpretTuffError>;

/** A compiled program: its JavaScript, and the operations that the JavaScript calls by index as $[n]. */
/** A let: the slot that holds its cell, and whether it may be assigned. */
export interface Variable {
  readonly slot: number;
  readonly mutable: boolean;
  /** True for out let and out params, and for a let that a method uses: fields of the struct a bare this builds. */
  readonly out?: boolean;
  readonly hidden?: boolean;
}

/** A drop declared so far, and the variables and fns it was declared among, which its body reads. */
export interface DropDecl {
  readonly stmt: FnStatement;
  readonly variables: ReadonlyMap<string, Variable>;
  readonly functions: ReadonlyMap<string, Declaring>;
}

/** A declared fn, and what it was declared among: the names its body sees. */
export interface Declaring {
  readonly declared: FnStatement;
  readonly names?: DeclaredAmong;
}

/** The variables, fns, and drops visible where a fn is declared. */
export interface DeclaredAmong {
  readonly variables: ReadonlyMap<string, Variable>;
  readonly functions: ReadonlyMap<string, Declaring>;
  readonly drops?: readonly DropDecl[];
}

/** A compiled method body, and the slots that its fields and params are bound in. */
export interface CompiledMethod {
  readonly run: () => Result<Value, InterpretTuffError>;
  readonly binds: ReadonlyMap<string, Variable>;
}

export interface Program {
  readonly code: string;
  readonly operations: readonly Operation[];
  /** The calls that the JavaScript makes by index as $call[n]. */
  readonly calls: readonly Call[];
  /** The library calls that the JavaScript makes by index as $lib[n]. */
  readonly libraries: readonly Library[];
  /** The calls of extern fns that the run replays, which each run gives. */
  readonly replay: HostRecord[];
  /** The cell of each let and parameter. Slot 0 holds args, which each run gives. */
  readonly slots: (MutableCell | undefined)[];
}

export interface Emitter {
  readonly source: string;
  /** Holds the step budget, which compiled code spends as the interpreter does. */
  readonly scope: Scope;
  readonly lines: string[];
  readonly operations: Operation[];
  readonly calls: Call[];
  readonly libraries: Library[];
  readonly replay: HostRecord[];
  /** The bodies of the drops, which alone run in the interpreter. */
  readonly dropBodies: Set<Expr>;
  /** The method bodies declared so far in the run, by their nodes. */
  readonly methods: Map<Expr, CompiledMethod>;
  /** The names that out fns have anywhere in the source, so a call can be compiled before its method is declared. */
  readonly methodNames: Set<string>;
  /** True once the program makes a closure or a fn value, which can call a fn that is already running. */
  reentrant: boolean;
  /** The type arguments of the call that is running, which the types its body names stand for. */
  typeArgs: Bindings;
  /** The value a return carries to the call of its fn. */
  returned: Value | undefined;
  names: number;
  /** What each let owns of the value in its slot, when the program declares drops. */
  readonly owners: (DropOwner | undefined)[];
  /** The drops the caller of the method that is running sees, which the values the method owns take. */
  callerDrops: readonly DropDecl[];
  /** True when the source may declare a drop, so the code marks moves and drops values. */
  readonly hasDrops: boolean;
  /** The cell of each let, which the compiled code reaches through its operations. */
  readonly slots: (MutableCell | undefined)[];
}

/** hosts is given for a run of its own, whose extern fns call them. Without it the run replays the calls the interpreter made. */
export function newEmitter(source: string, hosts?: HostFns): Emitter {
  const scope = rootScope(hosts);
  const replay: HostRecord[] = [];
  // The interpreter runs the drop bodies on this scope, so an extern fn they call takes its result from the same calls.
  if (hosts === undefined) scope.budget.replay = replay;


  return { source, scope, lines: [], operations: [], calls: [], libraries: [], replay, dropBodies: new Set(), methods: new Map(), methodNames: new Set([...source.matchAll(/\bout\s+fn\s+([A-Za-z_]\w*)/g)].flatMap((found) => found[1] ?? [])), returned: undefined, reentrant: false, typeArgs: new Map(), names: 0, slots: [undefined], owners: [undefined], callerDrops: [], hasDrops: /\bdrop\b/.test(source) };
}

/** Runs run with the slots holding cells, and then puts back what they held before. */
export function withSlots<T>(emitter: Emitter, cells: readonly (MutableCell | undefined)[], run: () => T): T {
  const held = emitter.slots.slice();
  const owned = emitter.owners.slice();
  for (const [slot, cell] of cells.entries()) emitter.slots[slot] = cell;

  const ran = run();
  for (const [slot, cell] of held.entries()) emitter.slots[slot] = cell;
  for (const [slot, owner] of owned.entries()) emitter.owners[slot] = owner;

  return ran;
}

/** A JavaScript name no other call gives. */
export function freshName(emitter: Emitter, prefix: string): string {
  emitter.names += 1;
  return `${prefix}${emitter.names}`;
}

/** The JavaScript that calls operation on the values named by inputs. */
function callOf(emitter: Emitter, operation: Operation, inputs: readonly string[]): string {
  emitter.operations.push(operation);
  return `$[${emitter.operations.length - 1}](${inputs.join(", ")})`;
}

/** Emits a call of operation, which returns its error from the compiled code, and gives the name that holds its value. */
export function emitOperation(emitter: Emitter, operation: Operation, ...inputs: string[]): string {
  const result = freshName(emitter, "r");
  const value = freshName(emitter, "t");
  emitter.lines.push(`const ${result} = ${callOf(emitter, operation, inputs)};`, `if (!${result}.ok) return ${result};`, `const ${value} = ${result}.value;`);
  return value;
}

/** Emits a call of the fn whose JavaScript name is body, and gives the name that holds its value. */
export function emitCallOf(emitter: Emitter, call: Call, body: string, inputs: readonly string[]): string {
  emitter.calls.push(call);
  const result = freshName(emitter, "r");
  const value = freshName(emitter, "t");
  emitter.lines.push(`const ${result} = $call[${emitter.calls.length - 1}](${[body, ...inputs].join(", ")});`, `if (!${result}.ok) return ${result};`, `const ${value} = ${result}.value;`);
  return value;
}

/** Emits the test of whether a failed result is a return on its way out, and runs leaving when it is. */
export function emitReturning(emitter: Emitter, result: string, leaving: () => void): void {
  emitter.lines.push(`if (!${result}.ok && ${result}.error === $returning) {`);
  leaving();
  emitter.lines.push("}");
}

/**
 * Emits a call of library on the part functions named by parts, and gives the name that holds its value. leaving emits what
 * a return out of one of the parts does here, once the library has dropped what it built.
 */
export function emitLibraryCall(emitter: Emitter, library: Library, parts: readonly string[], leaving?: () => void): string {
  emitter.libraries.push(library);
  const result = freshName(emitter, "r");
  const value = freshName(emitter, "t");
  emitter.lines.push(`const ${result} = $lib[${emitter.libraries.length - 1}](${parts.join(", ")});`);
  if (leaving !== undefined) emitReturning(emitter, result, leaving);

  emitter.lines.push(`if (!${result}.ok) return ${result};`, `const ${value} = ${result}.value;`);
  return value;
}

/** Emits the return of the value named by input. */
export function emitReturn(emitter: Emitter, operation: Operation, ...inputs: string[]): void {
  emitter.lines.push(`return ${callOf(emitter, operation, inputs)};`);
}

/** Emits the spending of one step of the budget, which each statement and call costs. */
export function emitStep(emitter: Emitter): void {
  const { source, scope } = emitter;
  // Every step that is not the last gives one shared result, so a long loop allocates nothing for its steps.
  const spentStep = ok({ kind: ValueKind.Void, value: 0n });
  emitOperation(emitter, () => {
    const spent = spendStep(source, scope);
    return spent === undefined ? spentStep : err(spent);
  });
}
