// The two results of a program: the number the interpreter's final value gives, and the outcome of the compiled JavaScript.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError as TuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { emitProgram } from "../compile/js/emit.ts";
import { execute, type Compiled, type Outcome } from "../runtime/run.ts";
import { pass } from "../runtime/trap.ts";
import type { TypeTable } from "../core/semantics/state/query.ts";
import type { Expr } from "../core/syntax/base/ast.ts";
import type { Refusal } from "../compile/js/base/writer.ts";
import type { HostFns } from "../core/semantics/state/scope.ts";
import { aKind, isStructKind } from "../core/semantics/types/base/kinds.ts";
import { isRefValue, isTyped, type Value } from "../core/semantics/types/base/operate.ts";
import { exhausted, thrownError } from "../core/syntax/base/nesting.ts";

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
  const written = writeProgram(tuffSourceCode, tree, types);
  if (!written.ok) return written;

  const program = written.value;
  try {
    return ok(execute("main", (machine) => program(machine), args, hosts));
  } catch (thrown) {
    if (exhausted(thrown)) return pass(thrown);

    return err(thrownError(tuffSourceCode, thrown));
  }
}

/** The function of the compiled JavaScript of the program. */
function writeProgram(tuffSourceCode: string, tree: Expr, types: TypeTable): Result<Compiled, TuffError> {
  try {
    return emitProgram(tree, types).match<Result<Compiled, TuffError>>(
      (body) => {
        const built = new Function("$", body);
        return ok((machine) => built(machine));
      },
      (error) => err(refused(tuffSourceCode, error)),
    );
  } catch (thrown) {
    // The compiler walks the tree by calling itself, so a deep tree can overflow the stack while it is written.
    if (thrown instanceof RangeError) return err(thrownError(tuffSourceCode, thrown));

    return err(mismatch(tuffSourceCode, `the compiler threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`));
  }
}

/** The number a program ends with, or the error for a final value that no number holds. */
export function toResult(tuffSourceCode: string, result: Value): Result<number, TuffError> {
  // The checker refuses every program that ends with a kind that no number is written from, so only a fault of tuffc reaches these.
  if (isRefValue(result) || !isTyped(result)) {
    return err(
      interpretError(
        InterpretTuffReason.InternalError,
        FILES.interpretTuff,
        echoInput(tuffSourceCode),
        `the program ends with ${aKind(result.kind)}, although the checker refuses a program that does not end with a number or boolean`,
        "a program that ends with a reference, an array, or a struct should have been refused before the run.",
        "report the source as a bug in tuffc.",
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
