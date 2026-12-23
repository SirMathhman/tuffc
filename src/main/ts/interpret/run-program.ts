// Runs a compiled program and gives the number it ends with. A compiled file imports this, so it must not reach the
// interpreter's entry or the TypeScript transpiler.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError as TuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { execute, type Body, type Program } from "../compile/compile.ts";
import type { HostRecord } from "../core/semantics/scope.ts";
import { aKind, isStructKind } from "../core/semantics/types/kinds.ts";
import { isRefValue, isTyped, type Value } from "../core/semantics/types/operate.ts";
import { thrownError } from "../core/syntax/nesting.ts";

/** The largest magnitude a result may have to be returned exactly as a number. */
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** Builds the error for a program on which the interpreter and the compiler disagree, or on which the compiled code fails. */
export function mismatch(tuffSourceCode: string, cause: string): TuffError {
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
export function compiledThrew(tuffSourceCode: string, thrown: unknown): TuffError {
  if (thrown instanceof RangeError) return thrownError(tuffSourceCode, thrown);

  return mismatch(tuffSourceCode, `the compiled code threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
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

/** The number a program ends with, or the error for a final value that no number holds. */
export function toResult(tuffSourceCode: string, result: Value): Result<number, TuffError> {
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
