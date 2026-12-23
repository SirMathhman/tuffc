import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError as TuffError,
  echoInput,
} from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import type { Expr } from "../core/syntax/ast.ts";
import { evaluate } from "../core/semantics/evaluate.ts";
import { compile } from "../compile/compile.ts";
import { ARGS, frontEnd } from "./front-end.ts";
import { rootScope, toCell, type HostFns, type HostRecord } from "../core/semantics/scope.ts";
import { argsValue } from "../core/semantics/arrays/text.ts";
import { linkSourceModules } from "./source-modules.ts";
import type { NativeImport } from "../core/syntax/parse-base.ts";
import { loadNatives } from "./native-libraries.ts";
import { transpileNative } from "./native-transpile.ts";
import { compiledThrew, mismatch, runProgram, toResult, uncompiled } from "./run-program.ts";
import { thrownError } from "../core/syntax/nesting.ts";

export { MAX_ARGS, MAX_ARGS_BYTES, MAX_SOURCE_LENGTH } from "./front-end.ts";

/** Evaluates a Tuff program of numbers, booleans, operators, grouping symbols, and bindings. Returns the value or the error. */
export function interpretAndCompileTuff(
  tuffSourceCode: string,
  hosts: HostFns = {},
  args: readonly string[] = [],
): Result<number, TuffError> {
  // The front end runs once. The interpreter and the compiler both read the tree it gives, and neither writes to it.
  const tree = frontEnd(tuffSourceCode, args);
  if (!tree.ok) return tree;

  return runBoth(tuffSourceCode, tree.value, hosts, args);
}

/** Runs the tree with the interpreter and with the compiler, and gives the result when the two agree. */
function runBoth(tuffSourceCode: string, tree: Expr, hosts: HostFns, args: readonly string[]): Result<number, TuffError> {
  // The calls of extern fns that the interpreter makes, which the compiled run replays.
  const hostLog: HostRecord[] = [];
  let interpretedResult: Result<number, TuffError>;
  try {
    interpretedResult = interpret(tuffSourceCode, tree, hosts, args, hostLog);
  } catch (thrown) {
    // Nesting adds up across calls, so a program within every limit on its text can still overflow while it runs.
    return err(thrownError(tuffSourceCode, thrown));
  }
  const compiledResult = compileAndExecute(tuffSourceCode, tree, args, hostLog);
  // The interpreter and the compiler agree when both return the same number, or both fail with the same message.
  if (interpretedResult.ok && compiledResult.ok && interpretedResult.value === compiledResult.value) {
    return interpretedResult;
  }
  if (!interpretedResult.ok && !compiledResult.ok && interpretedResult.error.message === compiledResult.error.message) {
    return interpretedResult;
  }

  return err(
    mismatch(
      tuffSourceCode,
      `the interpreter ${outcome(interpretedResult)}, but the compiler ${outcome(compiledResult)}`,
    ),
  );
}

/** Evaluates the source module that modules holds under the name entry, with the modules it reaches. No other source module is read.
 * Each native library that they import is TypeScript in natives, which is run here with full access to the process. */
export function interpretAndCompileTuffModules(
  entry: string,
  modules: Readonly<Record<string, string>>,
  natives: Readonly<Record<string, string>> = {},
): Result<number, TuffError> {
  const program = linkSourceModules(entry, modules);
  if (!program.ok) return program;

  // The program is checked before any library is run, so a program that does not compile runs no native code.
  const imports: NativeImport[] = [];
  const tree = frontEnd(program.value, [], imports);
  const result = tree.ok ? runWithNatives(program.value, tree.value, imports, natives) : tree;
  return program.value === modules[entry] ? result : restated(entry, result);
}

/** An error in a linked program names text the caller did not write, so it is restated with the entry as its input. */
export function restated<T>(entry: string, result: Result<T, TuffError>): Result<T, TuffError> {
  if (result.ok) return result;

  const { reason, file, cause, why, fix } = result.error;
  return err(interpretError(reason, file, echoInput(entry), `${cause} (in the program linked from this entry)`, why, fix));
}

/** Loads the libraries that a checked program imports from, and runs it with their functions as its hosts. */
function runWithNatives(source: string, tree: Expr, imports: readonly NativeImport[], natives: Readonly<Record<string, string>>): Result<number, TuffError> {
  const hosts = loadNatives(imports, natives, transpileNative);
  if (!hosts.ok) return hosts;

  return runBoth(source, tree, hosts.value, []);
}

/** Describes a result as the outcome a reader compares: the number it returned, or the message it failed with. */
function outcome(result: Result<number, TuffError>): string {
  return result.ok ? `returned ${result.value}` : `failed with "${result.error.message}"`;
}

/** Compiles the source to JavaScript and runs it. A program the compiler compiles no code for is a mismatch. */
function compileAndExecute(tuffSourceCode: string, tree: Expr, args: readonly string[], hostLog: readonly HostRecord[]): Result<number, TuffError> {
  try {
    const program = compile(tuffSourceCode, tree);
    if (program === undefined) return err(uncompiled(tuffSourceCode));

    return runProgram(tuffSourceCode, program, args, hostLog);
  } catch (e) {
    return err(compiledThrew(tuffSourceCode, e));
  }
}

function interpret(tuffSourceCode: string, tree: Expr, hosts: HostFns, args: readonly string[], hostLog: HostRecord[]): Result<number, TuffError> {
  const scope = { ...rootScope(hosts), bindings: new Map([[ARGS, { mutable: false, cell: toCell(argsValue(args)) }]]) };
  scope.budget.hostLog = hostLog;
  const value = evaluate(tuffSourceCode, tree, scope);

  return value.ok ? toResult(tuffSourceCode, value.value) : value;
}
