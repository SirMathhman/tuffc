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
import { importedTypes } from "./native-types.ts";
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
  return frontEnd(tuffSourceCode, args, undefined, types).andThen((tree) => runBoth(tuffSourceCode, tree, types, hosts, args));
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
  const reason = interpreted.match(() => undefined, (error) => error.reason);
  if (reason === InterpretTuffReason.HostFailure) return interpreted;

  return runCompiled(tuffSourceCode, tree, types, args, calls.replayed).andThen((outcome) => {
    // The two agree when both return the same number, having made the same host calls, or both fail for the same reason.
    const agree = interpreted.match(
      (value) => outcome.ok && value === outcome.value && calls.matched(),
      (error) => !outcome.ok && error.reason === outcome.reason,
    );
    if (agree) return interpreted;

    const first = interpreted.match((interpretedValue) => `returned ${interpretedValue}`, (error) => `failed with "${error.message}"`);
    const second = outcome.ok ? `returned ${outcome.value}${calls.matched() ? "" : " with other calls of extern fns"}` : `failed with "${outcome.message}"`;
    return err(mismatch(tuffSourceCode, `the interpreter ${first}, but the compiled code ${second}`));
  });
}

/** Evaluates the source module that modules holds under the name entry, with the modules it reaches. No other source module is read.
 * Each native library that they import is TypeScript in natives, which is run here with full access to the process. */
export function interpretAndCompileTuffModules(
  entry: string,
  modules: Readonly<Record<string, string>>,
  natives: Natives = {},
): Result<number, TuffError> {
  return linkSourceModules(entry, modules).andThen(({ source: program }) => {
    // The program is checked before any library is run, so a program that does not compile runs no native code.
    const imports: NativeImport[] = [];
    const types: TypeTable = new Map();
    const tree = frontEnd(program, [], imports, types, importedTypes(natives, interfacesOf));
    const result = tree.andThen((treeValue) => runWithNatives(program, treeValue, types, imports, natives));
    return program === modules[entry] ? result : restated(entry, result);
  });
}

/** An error in a linked program names text the caller did not write, so it is restated with the entry as its input. */
export function restated<T>(entry: string, result: Result<T, TuffError>): Result<T, TuffError> {
  return result.match(
    () => result,
    ({ reason, file, cause, why, fix, snippet }) => err(interpretError(reason, file, echoInput(entry), `${cause} (in the program linked from this entry)${snippet}`, why, fix)),
  );
}

/** Loads the libraries that a checked program imports from, and runs it with their functions as its hosts. */
function runWithNatives(source: string, tree: Expr, types: TypeTable, imports: readonly NativeImport[], natives: Natives): Result<number, TuffError> {
  return loadNatives(imports, natives, transpileNative).andThen((hosts) => runBoth(source, tree, types, hosts, []));
}

function interpret(tuffSourceCode: string, tree: Expr, boundary: Boundary, args: readonly string[]): Result<number, TuffError> {
  const scope = { ...rootScope(boundary), bindings: new Map([[ARGS, { mutable: false, cell: toCell(argsValue(args)) }]]) };
  const value = evaluate(tuffSourceCode, tree, scope);

  return value.andThen((valueValue) => toResult(tuffSourceCode, valueValue));
}
