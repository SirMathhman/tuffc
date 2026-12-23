// Emits the constructs whose values the runtime library builds: arrays, indexing, references, and structs. Each part of a
// construct is emitted as a JavaScript function of its own, which the library runs when and as often as it needs it, so parts
// run in the order, and behind the checks, that the language gives them. The library reads names through a scope that holds
// the cells of the names visible where the construct is compiled.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { evaluateAccess, evaluateAnnotatedArray, evaluateArray, evaluateRepeat, type EvaluateExpr } from "../core/semantics/arrays/evaluate-array.ts";
import { evaluateDeref, evaluateRef } from "../core/semantics/arrays/references.ts";
import type { MutableCell, Scope } from "../core/semantics/scope.ts";
import { evaluateStruct } from "../core/semantics/structs/evaluate-struct.ts";
import type { Value } from "../core/semantics/types/operate.ts";
import { accessChain, indexesOf } from "../core/syntax/access.ts";
import { ExprKind, TypeKind, type ArrayType, type Expr, type FieldExpr, type IndexExpr, type RefExpr } from "../core/syntax/ast.ts";
import { substitute } from "../core/syntax/types/instantiate.ts";
import { bindingsOf, dropFunctions, dropsReplaced, emitDrops } from "./drops/emit-drops.ts";
import { evaluate } from "../core/semantics/evaluate.ts";
import { RETURNING } from "../core/semantics/types/returning.ts";
import { emitLibraryCall, emitReturn, freshName, withSlots, type Emitter } from "./emitter.ts";
import type { EmitExpression, Names, Variable } from "./names.ts";

/** What a library call runs with: the evaluator of its parts, and the scope that holds the names it may read. */
export type LibraryRun = (evaluate: EvaluateExpr, scope: Scope) => Result<Value, InterpretTuffError>;

/** A construct the library builds: its parts, the names the library itself looks up, and the run of it. */
export interface Construct {
  readonly parts: readonly Expr[];
  readonly reads: readonly string[];
  /** The names a part sees that the library binds, such as those of the pattern of a match case. */
  readonly binds?: ReadonlyMap<Expr, ReadonlyMap<string, Variable>>;
  readonly run: LibraryRun;
  /** True for a construct whose parts run later, with the slots from where it was made, such as the body of a closure. */
  readonly captures?: boolean;
}

/** Emits each part as a function of its own, and gives their names. Undefined when a part is not compiled yet. */
export function emitParts(emitter: Emitter, names: Names, parts: readonly Expr[], binds: ReadonlyMap<Expr, ReadonlyMap<string, Variable>> | undefined, expression: EmitExpression): readonly string[] | undefined {
  const functions: string[] = [];
  for (const part of parts) {
    const name = freshName(emitter, "p");
    emitter.lines.push(`const ${name} = () => {`);
    const own = binds?.get(part);
    const variables = own === undefined ? names.variables : new Map([...names.variables, ...own]);
    // A return or a yield in a part drops what the part declares. What is around the construct drops after the construct has.
    const value = expression(emitter, { ...names, variables, pending: [], yieldDepth: 0 }, part);
    if (value === undefined) return undefined;

    emitReturn(emitter, (given: Value) => ok(given), value);
    emitter.lines.push("};");
    functions.push(name);
  }

  return functions;
}

/** Emits each part as a function, then the call of run with them. Undefined when a part is not compiled yet. */
export function emitLibrary(emitter: Emitter, names: Names, construct: Construct, expression: EmitExpression): string | undefined {
  const functions = emitParts(emitter, names, construct.parts, construct.binds, expression);
  return functions === undefined ? undefined : emitBuilt(emitter, names, construct, functions);
}

/** Emits the call of run on parts already emitted as the functions named. */
export function emitBuilt(emitter: Emitter, names: Names, construct: Construct, functions: readonly string[]): string {
  const { source } = emitter;
  const { parts, reads, binds, captures, run } = construct;
  const view = viewOf(emitter, names, reads);
  const positions = new Map(parts.map((part, index) => [part, index]));
  const evaluatePart = (given: (() => Result<Value, InterpretTuffError>)[]): EvaluateExpr => {
    const captured = captures === true ? emitter.slots.slice() : [];

    return (source, expr, scope) => {
      const own = binds?.get(expr);
      // A helper that drops a value also asks for the drop's body, which is no part and which the interpreter runs.
      const unknown = () => (emitter.dropBodies.has(expr) ? evaluate(source, expr, scope) : err(missingPart(source)));
      const thunk = given[positions.get(expr) ?? -1] ?? unknown;
      if (own === undefined) return thunk();

      return withSlots(emitter, captured, () => {
        const outer = emitter.typeArgs;
        emitter.typeArgs = scope.typeArgs;
        for (const [name, { slot }] of own) {
          emitter.slots[slot] = scope.bindings.get(name)?.cell;
          emitter.owners[slot] = scope.bindings.get(name)?.owner;
        }

        const ran = thunk();
        emitter.typeArgs = outer;
        // A return out of the body of a closure leaves its value where the call of the closure looks for it.
        if (!ran.ok && ran.error === RETURNING && scope.returns !== undefined) scope.returns.value = emitter.returned;

        return ran;
      });
    };
  };
  const pending = emitter.hasDrops ? (names.pending ?? []) : [];
  const leaving = pending.length === 0 ? undefined : () => emitDrops(emitter, names, pending);
  return emitLibraryCall(emitter, (...given) => run(evaluatePart(given), view()), functions, leaving);
}

/** The error for a part the library asks for that the compiler did not emit, which is a fault of the compiler. */
function missingPart(source: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.BackendMismatch,
    FILES.interpretTuff,
    echoInput(source),
    "the compiled code has no part for an expression it ran",
    "the compiler emits the parts of each construct ahead of the run, and this one was not among them.",
    "fix the compiler so that it emits this part, in src/main/ts/compile/.",
  );
}

/**
 * The scope the library reads names in: each name it looks up, with the cell it holds now. A loop gets the same scope again
 * until one of those names is bound to a new cell, so a run of the construct builds none.
 */
export function viewOf(emitter: Emitter, names: Names, reads: readonly string[]): () => Scope {
  const read = reads.flatMap((name): [string, Variable][] => {
    const variable = names.variables.get(name);
    return variable === undefined ? [] : [[name, variable]];
  });
  let held: readonly (MutableCell | undefined)[] = [];
  let scope: Scope | undefined;

  return () => {
    if (scope !== undefined && scope.typeArgs === emitter.typeArgs && read.every(([, { slot }], index) => emitter.slots[slot] === held[index])) return scope;

    held = read.map(([, { slot }]) => emitter.slots[slot]);
    const functions = emitter.hasDrops ? dropFunctions(emitter, names) : emitter.scope.functions;
    scope = { ...emitter.scope, typeArgs: emitter.typeArgs, functions, bindings: bindingsOf(emitter, read) };
    return scope;
  };
}

/** Emits an array, index, field, reference, dereference, or struct. Undefined for a construct that is not compiled yet. */
export function emitHeld(emitter: Emitter, names: Names, expr: Expr, expression: EmitExpression): string | undefined {
  const { source } = emitter;
  if (expr.kind === ExprKind.Array) {
    const { repeat } = expr;
    if (repeat !== undefined && repeat.param === undefined && repeat.count === 0n) return undefined;

    const run: LibraryRun = (evaluate, scope) => (repeat === undefined ? evaluateArray(source, expr.elements, scope, evaluate, dropsReplaced(emitter, names)) : evaluateRepeat(source, expr, repeat, scope, evaluate));
    return emitLibrary(emitter, names, { parts: expr.elements, reads: [], run }, expression);
  }
  if (expr.kind === ExprKind.Index || expr.kind === ExprKind.Field) return emitAccess(emitter, names, expr, expression);
  if (expr.kind === ExprKind.Ref) return emitRef(emitter, names, expr, expression);
  if (expr.kind === ExprKind.Deref) return emitLibrary(emitter, names, { parts: [expr.operand], reads: [], run: (evaluate, scope) => evaluateDeref(source, expr, scope, evaluate) }, expression);
  if (expr.kind === ExprKind.Struct) {
    const parts = expr.fields.map((field) => field.value);
    return emitLibrary(emitter, names, { parts, reads: [], run: (evaluate, scope) => evaluateStruct(source, expr, scope, evaluate, dropsReplaced(emitter, names)) }, expression);
  }

  return undefined;
}

function emitAccess(emitter: Emitter, names: Names, expr: IndexExpr | FieldExpr, expression: EmitExpression): string | undefined {
  const { source } = emitter;
  const { root, path } = accessChain(expr);

  // A name is read where it is held, and a * chain from the value its operand refers to.
  const roots = root.kind === ExprKind.Identifier ? [] : root.kind === ExprKind.Deref ? [root.operand, root] : [root];

  const reads = root.kind === ExprKind.Identifier ? [root.name] : [];
  return emitLibrary(emitter, names, { parts: [...indexesOf(path), ...roots], reads, run: (evaluate, scope) => evaluateAccess(source, expr, scope, evaluate, dropsReplaced(emitter, names)) }, expression);
}

function emitRef(emitter: Emitter, names: Names, expr: RefExpr, expression: EmitExpression): string | undefined {
  const { source } = emitter;

  const ends = [expr.range?.start, expr.range?.end].flatMap((end) => end ?? []);

  return emitLibrary(emitter, names, { parts: [...expr.indexes, ...ends], reads: [expr.name], run: (evaluate, scope) => evaluateRef(source, expr, scope, evaluate) }, expression);
}

/** The expressions of an array literal under an array annotation, which the library takes one by one. */
function leavesOf(elements: readonly Expr[], type: ArrayType): readonly Expr[] {
  return elements.flatMap((element) => (element.kind === ExprKind.Array && element.repeat === undefined && type.element.kind === TypeKind.Array ? leavesOf(element.elements, type.element) : [element]));
}

/** The annotation with the type arguments of the running call in it. */
function substituteArray(type: ArrayType, scope: Scope): ArrayType {
  const substituted = substitute(type, scope.typeArgs);
  return substituted.kind === TypeKind.Array ? substituted : type;
}

export function emitAnnotatedArray(emitter: Emitter, names: Names, elements: readonly Expr[], type: ArrayType, expression: EmitExpression): string | undefined {
  const { source } = emitter;
  return emitLibrary(emitter, names, { parts: leavesOf(elements, type), reads: [], run: (evaluate, scope) => evaluateAnnotatedArray(source, elements, substituteArray(type, scope), scope, evaluate, dropsReplaced(emitter, names)) }, expression);
}
