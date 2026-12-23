// The two results of a program: the number the interpreter's final value gives, and the outcome of the compiled JavaScript.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError as TuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { emitProgram } from "../compile/js/emit.ts";
import { execute, type Outcome } from "../runtime/run.ts";
import type { TypeTable } from "../core/semantics/query.ts";
import type { Expr } from "../core/syntax/ast.ts";
import type { Refusal } from "../compile/js/base/writer.ts";
import type { HostFns } from "../core/semantics/scope.ts";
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

/** The error for a program that the compiler gives no code for. */
export function refused(tuffSourceCode: string, refusal: Refusal): TuffError {
  return interpretError(refusal.reason, FILES.interpretTuff, echoInput(tuffSourceCode), refusal.cause, refusal.why, refusal.fix);
}

/** Compiles the program to JavaScript and runs it, calling the hosts. An error holds why no JavaScript was run to its end. */
export function runCompiled(tuffSourceCode: string, tree: Expr, types: TypeTable, args: readonly string[], hosts: HostFns): Result<Outcome, TuffError> {
  try {
    const body = emitProgram(tree, types);
    if (!body.ok) return err(refused(tuffSourceCode, body.error));

    const program = new Function("$", body.value);
    return ok(execute("main", (machine) => program(machine), args, () => hosts));
  } catch (thrown) {
    // The compiler walks the tree by calling itself, so a deep tree can overflow the stack while it is written.
    if (thrown instanceof RangeError) return err(thrownError(tuffSourceCode, thrown));

    return err(mismatch(tuffSourceCode, `the compiler threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`));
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
