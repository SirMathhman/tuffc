import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError as TuffError,
  echoInput,
} from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { aKind, isStructKind } from "../core/semantics/types/kinds.ts";
import { isRefValue, isTyped, type Value } from "../core/semantics/types/operate.ts";
import type { Expr } from "../core/syntax/ast.ts";
import { evaluate } from "../core/semantics/evaluate.ts";
import { compile, execute, type Body, type Program } from "../compile/compile.ts";
import { ARGS, frontEnd } from "./front-end.ts";
import { rootScope, toCell, type HostFns, type HostRecord } from "../core/semantics/scope.ts";
import { argsValue } from "../core/semantics/arrays/text.ts";
import { linkSourceModules } from "./source-modules.ts";
import type { NativeImport } from "../core/syntax/parse-base.ts";
import { loadNatives } from "./native-libraries.ts";
import { thrownError } from "../core/syntax/nesting.ts";

export { MAX_ARGS, MAX_ARGS_BYTES, MAX_SOURCE_LENGTH } from "./front-end.ts";

/** The largest magnitude a result may have to be returned exactly as a number. */
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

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
  const hosts = loadNatives(imports, natives);
  if (!hosts.ok) return hosts;

  return runBoth(source, tree, hosts.value, []);
}

/** Describes a result as the outcome a reader compares: the number it returned, or the message it failed with. */
function outcome(result: Result<number, TuffError>): string {
  return result.ok ? `returned ${result.value}` : `failed with "${result.error.message}"`;
}

/** Builds the error for a program on which the interpreter and the compiler disagree, or on which the compiled code fails. */
function mismatch(tuffSourceCode: string, cause: string): TuffError {
  return interpretError(
    InterpretTuffReason.BackendMismatch,
    FILES.interpretTuff,
    echoInput(tuffSourceCode),
    cause,
    "the interpreter and the compiler must give the same result for every program, and this one did not.",
    "fix the stage that gives the differing result, so that both paths return the same value or the same error.",
  );
}

/** The error for what compiled code threw: an overflow of the stack is depth, and anything else is a difference of the two runs. */
function compiledThrew(tuffSourceCode: string, thrown: unknown): TuffError {
  if (thrown instanceof RangeError) return thrownError(tuffSourceCode, thrown);

  return mismatch(tuffSourceCode, `the compiled code threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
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

/** The error for a program that the compiler gives no code for. */
export function uncompiled(tuffSourceCode: string): TuffError {
  return mismatch(tuffSourceCode, "the compiler gave no code, since it does not compile a construct that the program uses");
}

/** Runs a compiled program, or body in place of its JavaScript, and gives the number it ends with. */
export function runProgram(tuffSourceCode: string, program: Program, args: readonly string[], hostLog: readonly HostRecord[], body?: Body): Result<number, TuffError> {
  try {
    const value = execute(program, args, hostLog, body);
    if (program.replay.length > 0 && value.ok) return err(mismatch(tuffSourceCode, "the compiled code made fewer calls of extern fns than the interpreter"));

    return value.ok ? toResult(tuffSourceCode, value.value) : value;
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

/** The number a program ends with, or the error for a final value that no number holds. */
function toResult(tuffSourceCode: string, result: Value): Result<number, TuffError> {
  if (isRefValue(result)) {
    return err(
      interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.interpretTuff,
        echoInput(tuffSourceCode),
        `the program ends with ${aKind(result.kind)}, but a number or boolean is returned`,
        "a program returns a number or a boolean, and a reference is neither.",
        "end the program with the value the reference points to, such as *r.",
      ),
    );
  }
  if (!isTyped(result)) {
    return err(
      interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.interpretTuff,
        echoInput(tuffSourceCode),
        `the program ends with ${aKind(result.kind)}, but a number or boolean is returned`,
        "a program returns a single number or boolean, and a struct or an array is neither.",
        isStructKind(result.kind)
          ? "end the program with a field of the struct, such as p.x, so it returns a single value."
          : "end the program with an element of the array, such as a[0], so it returns a single value.",
      ),
    );
  }

  if (result.value > MAX_SAFE || result.value < -MAX_SAFE) {
    return err(
      interpretError(
        InterpretTuffReason.TooLarge,
        FILES.interpretTuff,
        echoInput(tuffSourceCode),
        `the result ${result.value} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`,
        "interpretTuff returns a number, which holds only the safe integer range exactly, and this result is outside it.",
        `make the result a value within ±${Number.MAX_SAFE_INTEGER}, such as by reading a smaller value from the program.`,
      ),
    );
  }

  return ok(Number(result.value));
}
