import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { elementCell, type EvaluateExpr } from "./evaluate-array.ts";
import { isStructKind, kindName } from "../types/operate.ts";
import {
  isScalarCell,
  lookup,
  misuse,
  mismatchInto,
  ReferenceKind,
  resolveDeref,
  storeInto,
  unknownName,
  type Binding,
  type Scope,
} from "../scope.ts";
import type { AssignDerefStatement, Expr, LetRefStatement } from "../../syntax/ast.ts";

/**
 * The binding of the place that a reference points to: the named binding itself,
 * or a value binding for one element of it when indexes are given.
 */
function placeOf(
  source: string,
  target: Binding,
  indexes: readonly Expr[],
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Binding, InterpretTuffError> {
  if (indexes.length === 0) return ok(target);

  const element = elementCell(source, target.cell, indexes.map((index) => ({ index })), scope, evaluateExpr);
  if (!element.ok) return element;

  return ok({ mutable: target.mutable, cell: element.value, reference: ReferenceKind.Value });
}

/**
 * Runs let NAME = &[mut] TARGET[index]... . The new name refers to the place,
 * which may be a reference or an element of an array.
 */
export function runLetRef(
  source: string,
  stmt: LetRefStatement,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Scope, InterpretTuffError> {
  const target = lookup(scope, stmt.target);
  if (target === undefined) {
    return err(unknownName(FILES.evaluate, source, stmt.target));
  }
  if (stmt.writable && !target.mutable) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `"${echoInput(stmt.target)}" was declared without mut, so it cannot be borrowed with &mut`,
        `declare it as let mut ${echoInput(stmt.target)} = ...; to allow &mut ${echoInput(stmt.target)}.`,
      ),
    );
  }

  const place = placeOf(source, target, stmt.indexes, scope, evaluateExpr);
  if (!place.ok) return place;

  const bindings = new Map(scope.bindings);
  bindings.set(stmt.name, {
    mutable: stmt.mutable,
    cell: place.value.cell,
    reference: stmt.writable ? ReferenceKind.Mutable : ReferenceKind.Shared,
    target: place.value,
  });
  return ok({ ...scope, bindings });
}

/**
 * Runs *NAME = expression or **NAME = expression. The reference that the last *
 * dereferences must be mutable, and the place it points to must be a number or
 * boolean, since a whole array is written one element at a time.
 */
export function runAssignDeref(
  source: string,
  stmt: AssignDerefStatement,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Scope, InterpretTuffError> {
  const binding = lookup(scope, stmt.name);
  if (binding === undefined) {
    return err(unknownName(FILES.evaluate, source, stmt.name));
  }

  const resolved = resolveDeref(source, stmt.name, binding, stmt.levels);
  if (!resolved.ok) return resolved;

  const { holder, place } = resolved.value;
  if (holder.reference === ReferenceKind.Shared) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `the * chain on "${echoInput(stmt.name)}" reaches a shared reference, which cannot be written through`,
        `bind the shared reference in this chain with &mut instead of &, so the write is allowed.`,
      ),
    );
  }
  if (place.reference !== ReferenceKind.Value) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `the * chain on "${echoInput(stmt.name)}" ends at a reference, so a number cannot be written into it`,
        `add one more * to reach the number, such as ${echoInput("*".repeat(stmt.levels + 1))}${echoInput(stmt.name)} = ...;`,
      ),
    );
  }
  if (!isScalarCell(place.cell)) {
    return err(
      misuse(
        FILES.evaluate,
        source,
        `the * chain on "${echoInput(stmt.name)}" reaches ${isStructKind(place.cell.kind) ? "a struct" : "an array"}, which cannot be written as a whole with *`,
        isStructKind(place.cell.kind)
          ? `write one field instead, such as ${echoInput(stmt.name)}.x = ...;`
          : `write one element instead, such as ${echoInput(stmt.name)}[0] = ...;`,
      ),
    );
  }

  const value = evaluateExpr(source, stmt.value, scope);
  if (!value.ok) return value;

  const mismatch = mismatchInto(
    FILES.evaluate,
    source,
    `the value reached through ${echoInput("*".repeat(stmt.levels))}${echoInput(stmt.name)}`,
    place.cell,
    value.value,
    `assign a value of type ${kindName(place.cell.kind)}, or declare a new name with let.`,
  );
  if (mismatch !== undefined) return err(mismatch);

  storeInto(place.cell, value.value);
  return ok(scope);
}
