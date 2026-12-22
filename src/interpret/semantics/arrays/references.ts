import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { elementCell, type EvaluateExpr } from "./evaluate-array.ts";
import { isStructKind, kindName } from "../types/kinds.ts";
import { isRefValue, type RefValue, type Value } from "../types/operate.ts";
import {
  isRefCell,
  isScalarCell,
  lengthMismatchInto,
  lookup,
  misuse,
  mismatchInto,
  storeInto,
  unknownName,
  valueOf,
  type MutableCell,
  type Scope,
} from "../scope.ts";
import type { AssignDerefStatement, DerefExpr, Expr, RefExpr } from "../../syntax/ast.ts";
import { placeText } from "../../syntax/access.ts";
import { isReceiverName } from "../../syntax/ast-kinds.ts";

/** A cell and whether it may be written through the way it was reached. */
interface Place {
  readonly cell: MutableCell;
  readonly writable: boolean;
}

/**
 * The place that NAME[index]... names. It is writable when the name is mut, or, once the
 * path passes through references, when the last of them is &mut.
 */
function placeOf(source: string, expr: RefExpr, scope: Scope, evaluateExpr: EvaluateExpr): Result<Place, InterpretTuffError> {
  const binding = lookup(scope, expr.name);
  if (binding === undefined) return err(unknownName(FILES.evaluate, source, expr.name));

  let cell = binding.cell;
  let writable = binding.mutable;
  for (const index of expr.indexes) {
    while (isRefCell(cell)) {
      writable = cell.kind.writable;
      cell = cell.target;
    }

    const element = elementCell(source, cell, [{ index }], scope, evaluateExpr);
    if (!element.ok) return element;

    cell = element.value;
  }

  return ok({ cell, writable });
}

/** Evaluates &[mut] NAME[index]... to a reference to that place. */
export function evaluateRef(
  source: string,
  expr: RefExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<RefValue, InterpretTuffError> {
  // A receiver that already is a reference is reborrowed, as the checker gives it: the reference is returned itself.
  const binding = lookup(scope, expr.name);
  if (isReceiverName(expr.name) && expr.indexes.length === 0 && binding !== undefined && isRefCell(binding.cell)) {
    const held = valueOf(binding.cell);
    if (isRefValue(held)) return ok(held);
  }

  const place = placeOf(source, expr, scope, evaluateExpr);
  if (!place.ok) return place;

  const { cell, writable } = place.value;
  if (expr.writable && !writable) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `"${echoInput(expr.name)}" is not mut and does not reach this place through a &mut reference, so it cannot be borrowed with &mut`,
        "a &mut reference needs a place that may be written, and this name is not mut and is not reached through a &mut reference.",
        `declare it as let mut ${echoInput(expr.name)} = ...; to allow &mut ${echoInput(expr.name)}.`,
      ),
    );
  }

  return ok({ kind: { referent: cell.kind, writable: expr.writable }, target: cell });
}

/** The cell that a * chain reaches, and whether the last reference it passed through is &mut. */
function follow(
  source: string,
  operand: Expr,
  levels: number,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Place, InterpretTuffError> {
  const value = evaluateExpr(source, operand, scope);
  if (!value.ok) return value;

  const name = echoInput(placeText(operand));
  const notReference = misuse(
    FILES.scope,
    source,
    `the * chain on "${name}" reaches a value that is not a reference, so it cannot be dereferenced`,
    "a * reads through a reference, and the value here is not one.",
    `remove a * from the chain, or bind a reference with let ${name} = &x; first.`,
  );
  if (!isRefValue(value.value)) return err(notReference);

  let cell = value.value.target;
  let writable = value.value.kind.writable;
  for (let level = 1; level < levels; level++) {
    if (!isRefCell(cell)) return err(notReference);

    writable = cell.kind.writable;
    cell = cell.target;
  }

  return ok({ cell, writable });
}

/** Reads the number that a * chain reaches. The chain must end at a number, not a reference, an array, or a struct. */
export function evaluateDeref(
  source: string,
  expr: DerefExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  const found = follow(source, expr.operand, expr.levels, scope, evaluateExpr);
  if (!found.ok) return found;

  const { cell } = found.value;
  const name = echoInput(placeText(expr.operand));
  if (isRefCell(cell)) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `the * chain on "${name}" ends at a reference, not a number`,
        "a number is read by *, and the chain stops one level early, at a reference.",
        `add one more * to reach the number, such as ${echoInput("*".repeat(expr.levels + 1))}${name}.`,
      ),
    );
  }
  if (!isScalarCell(cell)) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `the * chain on "${name}" reaches ${isStructKind(cell.kind) ? "a struct" : "an array"}, which cannot be read as a whole with *`,
        "a struct or an array is not read as a whole, so the chain must reach one of its parts.",
        isStructKind(cell.kind) ? `read one field instead, such as ${name}.x.` : `read one element instead, such as ${name}[0].`,
      ),
    );
  }

  return ok(valueOf(cell));
}

/**
 * Runs *TARGET = expression or **TARGET = expression. The reference that the last *
 * dereferences must be mutable, and the place it points to must be a number, boolean, or
 * reference, since a whole array or struct is written one part at a time.
 */
export function runAssignDeref(
  source: string,
  stmt: AssignDerefStatement,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Scope, InterpretTuffError> {
  const found = follow(source, stmt.target, stmt.levels, scope, evaluateExpr);
  if (!found.ok) return found;

  const { cell, writable } = found.value;
  const name = echoInput(placeText(stmt.target));
  const stars = echoInput("*".repeat(stmt.levels));
  if (!writable) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `the * chain on "${name}" reaches a shared reference, which cannot be written through`,
        "a shared reference in the chain forbids writes through it.",
        `bind the shared reference in this chain with &mut instead of &, so the write is allowed.`,
      ),
    );
  }
  if (!isScalarCell(cell) && !isRefCell(cell)) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `the * chain on "${name}" reaches ${isStructKind(cell.kind) ? "a struct" : "an array"}, which cannot be written as a whole with *`,
        "a struct or an array is not written as a whole, so the chain must reach one of its parts.",
        isStructKind(cell.kind) ? `write one field instead, such as ${name}.x = ...;` : `write one element instead, such as ${name}[0] = ...;`,
      ),
    );
  }

  const value = evaluateExpr(source, stmt.value, scope);
  if (!value.ok) return value;
  if (isRefCell(cell) && !isRefValue(value.value)) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `the * chain on "${name}" ends at a reference, so a number cannot be written into it`,
        "a number is written by *, and the chain stops one level early, at a reference.",
        `add one more * to reach the number, such as ${stars}*${name} = ...;`,
      ),
    );
  }

  const mismatch = mismatchInto(
    FILES.evaluate,
    source,
    `the value reached through ${stars}${name}`,
    cell,
    value.value,
    "the name holds one type, and the new value has another.",
    `assign a value of type ${kindName(cell.kind)}, or declare a new name with let.`,
  );
  if (mismatch !== undefined) return err(mismatch);

  const lengths = lengthMismatchInto(
    FILES.evaluate,
    source,
    `the value reached through ${stars}${name}`,
    cell,
    value.value,
    "an array's length is part of its type, so a value with another length cannot be stored there.",
    "assign a reference to an array with the same number of elements, or declare a new name with let.",
  );
  if (lengths !== undefined) return err(lengths);

  storeInto(cell, value.value);
  return ok(scope);
}
