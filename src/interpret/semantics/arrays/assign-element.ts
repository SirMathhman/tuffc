import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { kindName } from "../types/operate.ts";
import { elementCell, type EvaluateExpr } from "./evaluate-array.ts";
import {
  lookup,
  lengthMismatchInto,
  mismatchInto,
  ReferenceKind,
  referenceDepth,
  resolveDeref,
  storeInto,
  type Binding,
  type Scope,
} from "../scope.ts";
import type { AssignElementStatement } from "../../syntax/ast.ts";

/**
 * Checks that an element may be written through the name. A value must be mut.
 * A reference must reach its value through a mutable reference, the last one in
 * its chain, as a write through * does.
 */
function checkWritable(source: string, name: string, binding: Binding): Result<undefined, InterpretTuffError> {
  const depth = referenceDepth(binding);
  if (depth === 0) {
    if (binding.mutable) return ok(undefined);

    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `"${echoInput(name)}" was declared without mut, so its elements cannot be assigned`,
        `declare it as let mut ${echoInput(name)} = ...; to allow element assignment.`,
      ),
    );
  }

  const resolved = resolveDeref(source, name, binding, depth);
  if (!resolved.ok) return resolved;
  if (resolved.value.holder.reference === ReferenceKind.Shared) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `"${echoInput(name)}" reaches its array through a shared reference, which cannot be written through`,
        `bind the shared reference in this chain with &mut instead of &, so the element write is allowed.`,
      ),
    );
  }

  return ok(undefined);
}

/**
 * Runs NAME[index]... = expression. The stored value must have the element's
 * type, and it is stored into the element's own cell.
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

  const writable = checkWritable(source, stmt.name, binding);
  if (!writable.ok) return writable;

  const element = elementCell(source, binding.cell, stmt.indexes, scope, evaluateExpr);
  if (!element.ok) return element;

  const value = evaluateExpr(source, stmt.value, scope);
  if (!value.ok) return value;

  const mismatch = mismatchInto(
    FILES.evaluate,
    source,
    `an element of ${echoInput(stmt.name)}`,
    element.value,
    value.value,
    `assign a value of type ${kindName(element.value.kind)}, so the element keeps its type.`,
  );
  if (mismatch !== undefined) return err(mismatch);

  const lengths = lengthMismatchInto(
    FILES.evaluate,
    source,
    `an element of ${echoInput(stmt.name)}`,
    element.value,
    value.value,
    "assign an array with the same number of elements, so the element keeps its length.",
  );
  if (lengths !== undefined) return err(lengths);

  storeInto(element.value, value.value);
  return ok(scope);
}
