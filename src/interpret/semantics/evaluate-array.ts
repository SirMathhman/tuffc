import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import {
  aKind,
  isTyped,
  sameKind,
  ValueKind,
  type Value,
} from "./operate.ts";
import type { Scope } from "./scope.ts";
import type { Expr, IndexExpr } from "../syntax/ast.ts";

/** Evaluates one expression in a scope. Passed in because evaluate calls this module, and this module needs evaluate for its parts. */
export type EvaluateExpr = (
  source: string,
  expr: Expr,
  scope: Scope,
) => Result<Value, InterpretTuffError>;

function typeMismatch(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.evaluate, echoInput(source), cause, fix);
}

/** Evaluates an array literal. Every element must have the type of the first element. */
export function evaluateArray(
  source: string,
  elements: readonly Expr[],
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  let values: readonly Value[] = [];
  for (const element of elements) {
    const value = evaluateExpr(source, element, scope);
    if (!value.ok) return value;

    const first = values[0];
    if (first !== undefined && !sameKind(first.kind, value.value.kind)) {
      return err(
        typeMismatch(
          source,
          `the elements of an array must all have the same type, but element ${values.length + 1} is ${aKind(value.value.kind)} and element 1 is ${aKind(first.kind)}`,
          `make every element the same type, such as [1, 2, 3], or put arrays of one element type in an array of arrays.`,
        ),
      );
    }

    values = [...values, value.value];
  }

  const first = values[0];
  if (first === undefined) {
    return err(
      typeMismatch(
        source,
        "an array has no elements, where at least one is required",
        "write at least one element between the brackets, such as [1, 2].",
      ),
    );
  }

  return ok({ kind: { element: first.kind }, elements: values });
}

/** Reads one element of an array. The index must be a number from 0 up to one less than the length. */
export function evaluateIndex(
  source: string,
  expr: IndexExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  const target = evaluateExpr(source, expr.target, scope);
  if (!target.ok) return target;

  const array = target.value;
  if (isTyped(array)) {
    return err(
      typeMismatch(
        source,
        `[] needs an array, but the value indexed is ${aKind(array.kind)}`,
        "index an array, such as let a = [1, 2]; a[0].",
      ),
    );
  }

  const index = evaluateExpr(source, expr.index, scope);
  if (!index.ok) return index;
  if (!isTyped(index.value) || index.value.kind !== ValueKind.Number) {
    return err(
      typeMismatch(
        source,
        `the index is ${aKind(index.value.kind)}, but a number is required`,
        "use a number as the index, such as a[0] or a[i + 1].",
      ),
    );
  }

  const position = index.value.value;
  const element = array.elements[Number(position)];
  if (element === undefined) {
    return err(
      interpretError(
        InterpretTuffReason.IndexOutOfRange,
        FILES.evaluate,
        echoInput(source),
        `index ${position} is outside the array, which has ${array.elements.length} elements`,
        `use an index from 0 to ${array.elements.length - 1}, such as a[0].`,
      ),
    );
  }

  return ok(element);
}
