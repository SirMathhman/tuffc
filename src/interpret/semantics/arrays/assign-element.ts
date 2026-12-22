import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { isStructKind, kindName, type Kind, type Value } from "../types/operate.ts";
import { annotate } from "../types/type-test.ts";
import { fieldCell } from "../structs/field-cell.ts";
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
  type MutableCell,
  type Scope,
} from "../scope.ts";
import type { Accessor, AssignElementStatement, FieldDecl } from "../../syntax/ast.ts";

/** The words for a value and its parts: a struct has fields, and an array has elements. */
interface Words {
  readonly whole: string;
  readonly part: string;
}

function wordsFor(kind: Kind): Words {
  return isStructKind(kind) ? { whole: "struct", part: "field" } : { whole: "array", part: "element" };
}

/**
 * Checks that a part may be written through the name. A value must be mut.
 * A reference must reach its value through a mutable reference, the last one in
 * its chain, as a write through * does.
 */
function checkWritable(source: string, name: string, binding: Binding): Result<undefined, InterpretTuffError> {
  const { whole, part } = wordsFor(binding.cell.kind);
  const depth = referenceDepth(binding);
  if (depth === 0) {
    if (binding.mutable) return ok(undefined);

    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `"${echoInput(name)}" was declared without mut, so its ${part}s cannot be assigned`,
        `declare it as let mut ${echoInput(name)} = ...; to allow ${part} assignment.`,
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
        `"${echoInput(name)}" reaches its ${whole} through a shared reference, which cannot be written through`,
        `bind the shared reference in this chain with &mut instead of &, so the ${part} write is allowed.`,
      ),
    );
  }

  return ok(undefined);
}

/** The cell a path writes to, and its declaration when the last step is a field. */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
interface Target {
  readonly cell: MutableCell;
  readonly field?: FieldDecl;
}

/** Follows a path that is being written, so every field on it must be mut. */
function targetOf(
  source: string,
  target: Target,
  path: readonly Accessor[],
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Target, InterpretTuffError> {
  const [step, ...rest] = path;
  if (step === undefined) return ok(target);
  if ("index" in step) {
    const element = elementCell(source, target.cell, [step], scope, evaluateExpr);

    return element.ok ? targetOf(source, { cell: element.value }, rest, scope, evaluateExpr) : element;
  }

  const found = fieldCell(source, target.cell, step.field);
  if (!found.ok) return found;
  if (!found.value.field.mutable) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `the field "${echoInput(step.field)}" was declared without mut, so nothing in it can be assigned`,
        `declare the field as mut ${echoInput(step.field)} in its struct to allow assignment.`,
      ),
    );
  }

  return targetOf(source, found.value, rest, scope, evaluateExpr);
}

/** Stores a value into a field, where a plain number takes a sized field's type. */
function storeField(
  source: string,
  cell: MutableCell,
  field: FieldDecl,
  value: Value,
): Result<undefined, InterpretTuffError> {
  const given = annotate(source, field.type, value);
  if (!given.ok) return given;

  storeInto(cell, given.value);
  return ok(undefined);
}

/**
 * Runs NAME[index].field... = expression. The stored value must have the part's
 * type, and it is stored into the part's own cell.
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
        `declare "${echoInput(stmt.name)}" with let before assigning to a part of it.`,
      ),
    );
  }

  const writable = checkWritable(source, stmt.name, binding);
  if (!writable.ok) return writable;

  const element = targetOf(source, { cell: binding.cell }, stmt.path, scope, evaluateExpr);
  if (!element.ok) return element;

  const value = evaluateExpr(source, stmt.value, scope);
  if (!value.ok) return value;

  const { cell, field } = element.value;
  if (field !== undefined) {
    const stored = storeField(source, cell, field, value.value);

    return stored.ok ? ok(scope) : stored;
  }

  const mismatch = mismatchInto(
    FILES.evaluate,
    source,
    `an element of ${echoInput(stmt.name)}`,
    cell,
    value.value,
    `assign a value of type ${kindName(cell.kind)}, so the element keeps its type.`,
  );
  if (mismatch !== undefined) return err(mismatch);

  const lengths = lengthMismatchInto(
    FILES.evaluate,
    source,
    `an element of ${echoInput(stmt.name)}`,
    cell,
    value.value,
    "assign an array with the same number of elements, so the element keeps its length.",
  );
  if (lengths !== undefined) return err(lengths);

  storeInto(cell, value.value);
  return ok(scope);
}
