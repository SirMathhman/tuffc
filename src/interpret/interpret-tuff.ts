import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError as TuffError,
  echoInput,
} from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { check } from "./semantics/checking/check.ts";
import { checkMoves } from "./semantics/borrow/moves.ts";
import { aKind, isStructKind } from "./semantics/types/kinds.ts";
import { isRefValue, isTyped, type Value } from "./semantics/types/operate.ts";
import type { Expr } from "./syntax/ast.ts";
import { evaluate } from "./semantics/evaluate.ts";
import { compile, execute } from "./compile/compile.ts";
import { parse } from "./syntax/parse.ts";
import { rootScope, toCell, type HostFns } from "./semantics/scope.ts";
import { argsValue } from "./semantics/arrays/text.ts";
import { argsKind } from "./semantics/types/kinds.ts";
import { tokenize } from "./syntax/tokenize.ts";

/** The name a program reads its command-line arguments by. */
const ARGS = "args";

/**
 * Longest source text accepted, in characters. Longer input is rejected before it is scanned.
 * The cap also bounds stack depth: the parser and evaluator recurse once per nesting level,
 * so raising this cap requires a nesting-depth limit first.
 */
export const MAX_SOURCE_LENGTH = 1024;

/** Most arguments a program accepts. */
export const MAX_ARGS = 64;

/** Most UTF-8 bytes all arguments hold together. Each byte is built before the run, outside the step budget. */
export const MAX_ARGS_BYTES = 1024;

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

  const interpretedResult = interpret(tuffSourceCode, tree.value, hosts, args);
  const compiledResult = compileAndExecute(tuffSourceCode, tree.value, args);
  // The compiler declines a program that uses a construct it does not compile yet, so only the interpreter answers for it.
  if (compiledResult === undefined) return interpretedResult;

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

/** Compiles the source to JavaScript and runs it. Undefined when the compiler declines the program. */
function compileAndExecute(tuffSourceCode: string, tree: Expr, args: readonly string[]): Result<number, TuffError> | undefined {
  try {
    const program = compile(tuffSourceCode, tree);
    if (program === undefined) return undefined;

    const value = execute(program, args);
    return value.ok ? toResult(tuffSourceCode, value.value) : value;
  } catch (e) {
    const thrown = e instanceof Error ? e.message : String(e);
    return err(mismatch(tuffSourceCode, `the compiled code threw: ${thrown}`));
  }
}

/** The error for arguments over a limit, found before any of them is built. */
function argsProblem(tuffSourceCode: string, args: readonly string[]): TuffError | undefined {
  const tooLarge = (cause: string, fix: string): TuffError =>
    interpretError(InterpretTuffReason.TooLarge, FILES.interpretTuff, echoInput(tuffSourceCode), cause, "the arguments are too large to build before the program runs.", fix);
  if (args.length > MAX_ARGS) return tooLarge(`the program was given ${args.length} arguments, limit is ${MAX_ARGS}`, `pass at most ${MAX_ARGS} arguments.`);

  const bytes = args.reduce((total, arg) => total + Buffer.byteLength(arg, "utf8"), 0);
  if (bytes > MAX_ARGS_BYTES) return tooLarge(`the arguments hold ${bytes} bytes, limit is ${MAX_ARGS_BYTES}`, `pass at most ${MAX_ARGS_BYTES} UTF-8 bytes of arguments in total.`);

  return undefined;
}

/** Tokenizes, parses, and checks the source. The interpreter and the compiler both start from the tree it gives. */
function frontEnd(tuffSourceCode: string, args: readonly string[]): Result<Expr, TuffError> {
  if (tuffSourceCode.length > MAX_SOURCE_LENGTH) {
    return err(
      interpretError(
        InterpretTuffReason.TooLong,
        FILES.interpretTuff,
        echoInput(tuffSourceCode),
        `input is ${tuffSourceCode.length} characters, limit is ${MAX_SOURCE_LENGTH}`,
        "the input is too long.",
        `use at most ${MAX_SOURCE_LENGTH} characters.`,
      ),
    );
  }
  if (tuffSourceCode.length === 0) {
    return err(
      interpretError(
        InterpretTuffReason.MalformedExpression,
        FILES.interpretTuff,
        echoInput(tuffSourceCode),
        "input is empty",
        "an empty input has no expression to evaluate.",
        `write an expression, such as "1 + 2" or "true && false".`,
      ),
    );
  }

  const oversized = argsProblem(tuffSourceCode, args);
  if (oversized !== undefined) return err(oversized);

  const tokens = tokenize(tuffSourceCode);
  if (!tokens.ok) return tokens;

  const tree = parse(tuffSourceCode, tokens.value);
  if (!tree.ok) return tree;

  const checked = check(tuffSourceCode, tree.value, new Map([[ARGS, argsKind()]]));
  if (!checked.ok) return checked;

  const moved = checkMoves(tuffSourceCode, tree.value);
  if (!moved.ok) return moved;

  return ok(tree.value);
}

function interpret(tuffSourceCode: string, tree: Expr, hosts: HostFns, args: readonly string[]): Result<number, TuffError> {
  const scope = { ...rootScope(hosts), bindings: new Map([[ARGS, { mutable: false, cell: toCell(argsValue(args)) }]]) };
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
