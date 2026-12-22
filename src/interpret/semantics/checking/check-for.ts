import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { ForStatement, Statement } from "../../syntax/ast.ts";
import { bindName, type InferKind, type NameKinds } from "../functions.ts";
import { isArrayKind, isRefKind } from "../types/kinds.ts";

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
  const iterable = inferKind(source, stmt.iterable, kinds);
  if (!iterable.ok) return iterable;

  const kind = iterable.value;
  if (kind === undefined || !isArrayKind(kind)) {
    const throughRef = kind !== undefined && isRefKind(kind);
    return err(
      interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.check,
        echoInput(source),
        throughRef ? `the value after "in" in a for loop is a reference, and a loop cannot go through a reference yet` : `the value after "in" in a for loop is not an array`,
        throughRef ? "a for loop goes through the elements of an array itself, and a reference is not that array." : "a for loop goes through each element of an array, and the value after in is not one.",
        throughRef ? "name the array itself after in, such as for (element in array) { ... } where array is declared as [1, 2, 3]." : `give the loop an array, such as for (element in array) { ... } where array is declared as [1, 2, 3].`,
      ),
    );
  }

  const body = checkStatements(source, stmt.body, bindName(new Map(kinds), stmt.name, kind.element, false, false));
  if (!body.ok) return body;

  return ok(kinds);
}
