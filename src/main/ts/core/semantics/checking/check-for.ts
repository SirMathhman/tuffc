import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { ForStatement, Statement } from "../../syntax/base/ast.ts";
import { inLoop, outsideLoop } from "../functions/check-return.ts";
import { bindName } from "../functions/functions.ts";
import { type InferKind, type NameKinds } from "../calls/signature/signature.ts";
import { arrayOf } from "../types/base/kinds.ts";

/**
 * Checks a for loop: its iterable must be an array, and its body sees the name bound to one element, read-only.
 * The body is checked in a scope of its own, so the names it declares do not outlive the loop.
 */
export function checkFor(
  source: string,
  stmt: ForStatement,
  kinds: NameKinds,
  inferKind: InferKind,
  checkStatements: (source: string, statements: readonly Statement[], kinds: NameKinds) => Result<NameKinds, InterpretTuffError>,
): Result<NameKinds, InterpretTuffError> {
  return outsideLoop(() => inferKind(source, stmt.iterable, kinds)).andThen((iterable) => {
    const array = arrayOf(iterable);
    if (array === undefined) {
      return err(
        interpretError(
          InterpretTuffReason.TypeMismatch,
          FILES.check,
          echoInput(source),
          `the value after "in" in a for loop is not an array, or a reference to one`,
          "a for loop goes through each element of an array, and the value after in is neither an array nor a reference to one.",
          `give the loop an array, such as for (element in array) { ... } where array is declared as [1, 2, 3], or a reference to one, such as &array.`,
        ),
      );
    }

    return inLoop(() => checkStatements(source, stmt.body, bindName(new Map(kinds), stmt.name, array.element, false, false))).map(() => kinds);
  });
}
