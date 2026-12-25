import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError as TuffError,
  echoInput,
} from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import type { Expr } from "../core/syntax/base/ast.ts";
import { evaluate } from "../core/semantics/evaluate.ts";
import type { TypeTable } from "../core/semantics/state/query.ts";
import { ARGS, frontEnd } from "./front-end.ts";
import { rootScope, toCell, type HostFns } from "../core/semantics/state/scope.ts";
import type { Boundary } from "../core/semantics/state/boundary.ts";
import { argsValue } from "../core/semantics/arrays/text.ts";
import { linkSourceModules } from "./source-modules.ts";
import type { NativeImport } from "../core/syntax/base/parse-base.ts";
import { loadNatives, type Natives } from "./native-libraries.ts";
import { recording } from "./replay.ts";
import { interfacesOf, transpileNative } from "./native-transpile.ts";
import { importTypes } from "./native-types.ts";
import { mismatch, runCompiled, toResult } from "./run-program.ts";
import { exhausted, thrownError } from "../core/syntax/base/nesting.ts";
import { pass } from "../runtime/trap.ts";

export { MAX_ARGS, MAX_ARGS_BYTES, MAX_SOURCE_LENGTH } from "./front-end.ts";

/** Evaluates a Tuff program of numbers, booleans, operators, grouping symbols, and bindings. Returns the value or the error. */
export function interpretAndCompileTuff(
  tuffSourceCode: string,
  hosts: HostFns = {},
  args: readonly string[] = [],
): Result<number, TuffError> {
  // The front end runs once. The interpreter and the compiler both read the tree it gives, and neither writes to it.
  const types: TypeTable = new Map();
  const tree = frontEnd(tuffSourceCode, args, undefined, types);
  if (!tree.ok) return tree;

  return runBoth(tuffSourceCode, tree.value, types, hosts, args);
}

/** Runs the tree with the interpreter and with the compiled JavaScript, and gives the result when the two agree. */
function runBoth(tuffSourceCode: string, tree: Expr, types: TypeTable, hosts: HostFns, args: readonly string[]): Result<number, TuffError> {
  const calls = recording(hosts);
  let interpreted: Result<number, TuffError>;
  try {
    interpreted = interpret(tuffSourceCode, tree, calls.boundary, args);
  } catch (thrown) {
    // Running out of stack or memory is no fault of the program, and what a host throws is its own, so neither is caught.
    if (exhausted(thrown) || calls.threw(thrown)) return pass(thrown);

    return err(thrownError(tuffSourceCode, thrown));
  }
  // A host may catch the error of a missing host that its callback needed, which the run still fails for.
  const missing = calls.missing();
  if (missing !== undefined) return err(missing);
  // A compiled program does not check that it has its hosts, so it is not run without one.
  if (!interpreted.ok && interpreted.error.reason === InterpretTuffReason.HostFailure) return interpreted;

  const compiled = runCompiled(tuffSourceCode, tree, types, args, calls.replayed);
  if (!compiled.ok) return compiled;

  const outcome = compiled.value;
  // The two agree when both return the same number, having made the same host calls, or both fail for the same reason.
  if (interpreted.ok && outcome.ok && interpreted.value === outcome.value && calls.matched()) return interpreted;
  if (!interpreted.ok && !outcome.ok && interpreted.error.reason === outcome.reason) return interpreted;

  const first = interpreted.ok ? `returned ${interpreted.value}` : `failed with "${interpreted.error.message}"`;
  const second = outcome.ok ? `returned ${outcome.value}${calls.matched() ? "" : " with other calls of extern fns"}` : `failed with "${outcome.message}"`;
  return err(mismatch(tuffSourceCode, `the interpreter ${first}, but the compiled code ${second}`));
}

/** Evaluates the source module that modules holds under the name entry, with the modules it reaches. No other source module is read.
 * Each native library that they import is TypeScript in natives, which is run here with full access to the process. */
export function interpretAndCompileTuffModules(
  entry: string,
  modules: Readonly<Record<string, string>>,
  natives: Natives = {},
): Result<number, TuffError> {
  const linked = linkSourceModules(entry, modules);
  if (!linked.ok) return linked;

  const program = importTypes(linked.value, natives, interfacesOf);
  if (!program.ok) return program;

  // The program is checked before any library is run, so a program that does not compile runs no native code.
  const imports: NativeImport[] = [];
  const types: TypeTable = new Map();
  const tree = frontEnd(program.value, [], imports, types);
  const result = tree.ok ? runWithNatives(program.value, tree.value, types, imports, natives) : tree;
  return program.value === modules[entry] ? result : restated(entry, result);
}

/** An error in a linked program names text the caller did not write, so it is restated with the entry as its input. */
export function restated<T>(entry: string, result: Result<T, TuffError>): Result<T, TuffError> {
  if (result.ok) return result;

  const { reason, file, cause, why, fix, snippet } = result.error;
  return err(interpretError(reason, file, echoInput(entry), `${cause} (in the program linked from this entry)${snippet}`, why, fix));
}

/** Loads the libraries that a checked program imports from, and runs it with their functions as its hosts. */
function runWithNatives(source: string, tree: Expr, types: TypeTable, imports: readonly NativeImport[], natives: Natives): Result<number, TuffError> {
  const hosts = loadNatives(imports, natives, transpileNative);
  if (!hosts.ok) return hosts;

  return runBoth(source, tree, types, hosts.value, []);
}

function interpret(tuffSourceCode: string, tree: Expr, boundary: Boundary, args: readonly string[]): Result<number, TuffError> {
  const scope = { ...rootScope(boundary), bindings: new Map([[ARGS, { mutable: false, cell: toCell(argsValue(args)) }]]) };
  const value = evaluate(tuffSourceCode, tree, scope);

  return value.ok ? toResult(tuffSourceCode, value.value) : value;
}
