import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { aKind, kindName, sameKind, type Value } from "./operate.ts";
import { indexValue, outOfRange, type EvaluateExpr } from "./evaluate-array.ts";
import {
  isScalarCell,
  lookup,
  misuse,
  ReferenceKind,
  storeInto,
  type MutableCell,
  type Scope,
} from "./scope.ts";
import type { AssignElementStatement, Expr } from "../syntax/ast.ts";

function typeMismatch(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.evaluate, echoInput(source), cause, fix);
}

/**
 * The cell of the element that the indexes select, from the outermost array
 * inward. Each index is evaluated in the scope before the element is stored.
 */
function elementCell(
  source: string,
  cell: MutableCell,
  indexes: readonly Expr[],
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<MutableCell, InterpretTuffError> {
  const [index, ...rest] = indexes;
  if (index === undefined) return ok(cell);
  if (isScalarCell(cell)) {
    return err(
      typeMismatch(
        source,
        `[] needs an array, but the value indexed is ${aKind(cell.kind)}`,
        "index an array, such as let mut a = [1, 2]; a[0] = 3;.",
      ),
    );
  }

  const evaluated = evaluateExpr(source, index, scope);
  if (!evaluated.ok) return evaluated;

  const position = indexValue(source, evaluated.value);
  if (!position.ok) return position;

  const element = cell.elements[Number(position.value)];
  if (element === undefined) return err(outOfRange(source, position.value, cell.elements.length));

  return elementCell(source, element, rest, scope, evaluateExpr);
}

/**
 * Runs NAME[index]... = expression. The name must be mut, and the stored value
 * must have the element's type. The value is stored into the element's own cell.
 */
export function runAssignElement(
  source: string,
  stmt: AssignElementStatement,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Scope, InterpretTuffError> {
  const binding = lookup(scope, stmt.name);
  if (binding === undefined) {
    return err(
      interpretError(
        InterpretTuffReason.UnknownIdentifier,
        FILES.evaluate,
        echoInput(source),
        `no binding named "${echoInput(stmt.name)}" is in scope`,
        `declare "${echoInput(stmt.name)}" with let before assigning to one of its elements.`,
      ),
    );
  }
  if (binding.reference !== ReferenceKind.Value) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `"${echoInput(stmt.name)}" is a reference, so its elements cannot be assigned through it`,
        `assign to the array by its own name, such as ${echoInput(stmt.name)}[0] = ...;.`,
      ),
    );
  }
  if (!binding.mutable) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `"${echoInput(stmt.name)}" was declared without mut, so its elements cannot be assigned`,
        `declare it as let mut ${echoInput(stmt.name)} = ...; to allow element assignment.`,
      ),
    );
  }

  const element = elementCell(source, binding.cell, stmt.indexes, scope, evaluateExpr);
  if (!element.ok) return element;

  const value = evaluateExpr(source, stmt.value, scope);
  if (!value.ok) return value;

  const mismatch = checkElementKind(source, stmt.name, element.value, value.value);
  if (mismatch !== undefined) return err(mismatch);

  storeInto(element.value, value.value);
  return ok(scope);
}

/** The error when the value's type is not the element's type, or undefined when they match. */
function checkElementKind(
  source: string,
  name: string,
  cell: MutableCell,
  value: Value,
): InterpretTuffError | undefined {
  if (sameKind(cell.kind, value.kind)) return undefined;

  return typeMismatch(
    source,
    `an element of ${name} holds ${aKind(cell.kind)}, but the new value is ${aKind(value.kind)}`,
    `assign a value of type ${kindName(cell.kind)}, so the element keeps its type.`,
  );
}
