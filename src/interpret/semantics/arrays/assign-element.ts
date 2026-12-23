import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { isStructKind, kindName, type Kind } from "../types/kinds.ts";
import { type Value } from "../types/operate.ts";
import { annotate } from "../types/type-test.ts";
import { fieldCell } from "./field-cell.ts";
import { elementCell, type EvaluateExpr } from "./evaluate-array.ts";
import {
  isRefCell,
  lookup,
  lengthMismatchInto,
  mismatchInto,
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

/** The cell a path writes to, its declaration when the last step is a field, and how it was reached. */
interface Target {
  readonly cell: MutableCell;
  readonly field?: FieldDecl;
  /** Whether the part may be written: the name is mut, or the last reference passed through is &mut. */
  readonly writable: boolean;
  readonly shared: boolean;
  /** A field on the way that is not mut, since the last reference passed through. */
  readonly frozen?: string;
}

/**
 * Follows a path that is being written. A reference on the way is passed through, so only
 * the fields after the last one need to be mut.
 */
function targetOf(
  source: string,
  target: Target,
  path: readonly Accessor[],
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Target, InterpretTuffError> {
  const [step, ...rest] = path;
  if (step === undefined) return ok(target);

  const { cell } = target;
  if (isRefCell(cell)) {
    const writable = cell.kind.writable;
    return targetOf(source, { cell: cell.target, writable, shared: !writable }, path, scope, evaluateExpr);
  }
  if ("index" in step) {
    const element = elementCell(source, cell, [step], scope, evaluateExpr);

    return element.ok
      ? targetOf(source, { ...target, cell: element.value, field: undefined }, rest, scope, evaluateExpr)
      : element;
  }

  const found = fieldCell(source, cell, step.field);
  if (!found.ok) return found;

  const frozen = target.frozen ?? (found.value.field.mutable ? undefined : step.field);

  return targetOf(source, { ...target, ...found.value, frozen }, rest, scope, evaluateExpr);
}

/** The error for writing a field that is not mut. */
function frozenField(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.evaluate,
    echoInput(source),
    `the field "${echoInput(name)}" was declared without mut, so nothing in it can be assigned`,
    "a field declared without mut cannot be assigned, so nothing reached through it can change.",
    `declare the field as mut ${echoInput(name)} in its struct to allow assignment.`,
  );
}

/** The error for writing a part that cannot be written: the name is not mut, or a shared reference is in the way. */
function notWritable(source: string, name: string, binding: Binding, shared: boolean): InterpretTuffError {
  let root = binding.cell;
  while (isRefCell(root)) root = root.target;

  const { whole, part } = wordsFor(root.kind);
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.evaluate,
    echoInput(source),
    shared
      ? `"${echoInput(name)}" reaches its ${whole} through a shared reference, which cannot be written through`
      : `"${echoInput(name)}" was declared without mut, so its ${part}s cannot be assigned`,
    shared
      ? "a shared reference forbids writes through it, and only a &mut reference allows them."
      : "a name declared without mut cannot have its parts assigned, and nothing reached through it can change.",
    shared
      ? `bind the shared reference in this chain with &mut instead of &, so the ${part} write is allowed.`
      : `declare it as let mut ${echoInput(name)} = ...; to allow ${part} assignment.`,
  );
}

/** Drops what a cell holds before an assignment replaces it. Passed in so this module does not import the drops. */
export type DropReplaced = (cell: MutableCell) => Result<undefined, InterpretTuffError>;

/** Stores a value into a field, where a plain number takes a sized field's type. */
function storeField(
  source: string,
  cell: MutableCell,
  field: FieldDecl,
  value: Value,
  dropReplaced: DropReplaced,
): Result<undefined, InterpretTuffError> {
  const given = annotate(source, field.type, value);
  if (!given.ok) return given;

  const dropped = dropReplaced(cell);
  if (!dropped.ok) return dropped;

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
  dropReplaced: DropReplaced,
): Result<Scope, InterpretTuffError> {
  const binding = lookup(scope, stmt.name);
  if (binding === undefined) {
    return err(
      interpretError(
        InterpretTuffReason.UnknownIdentifier,
        FILES.evaluate,
        echoInput(source),
        `no binding named "${echoInput(stmt.name)}" is in scope`,
        "a part can be assigned only once its name is bound, and no binding of that name is in scope.",
        `declare "${echoInput(stmt.name)}" with let before assigning to a part of it.`,
      ),
    );
  }

  const start = { cell: binding.cell, writable: binding.mutable, shared: false };
  const element = targetOf(source, start, stmt.path, scope, evaluateExpr);
  if (!element.ok) return element;
  if (!element.value.writable) return err(notWritable(source, stmt.name, binding, element.value.shared));
  if (element.value.frozen !== undefined) return err(frozenField(source, element.value.frozen));

  const value = evaluateExpr(source, stmt.value, scope);
  if (!value.ok) return value;

  const { cell, field } = element.value;
  if (field !== undefined) {
    const stored = storeField(source, cell, field, value.value, dropReplaced);

    return stored.ok ? ok(scope) : stored;
  }

  const mismatch = mismatchInto(
    FILES.evaluate,
    source,
    `an element of ${echoInput(stmt.name)}`,
    cell,
    value.value,
    "an element keeps the type of its array, so the new value must have that type.",
    `assign a value of type ${kindName(cell.kind)}, so the element keeps its type.`,
  );
  if (mismatch !== undefined) return err(mismatch);

  const lengths = lengthMismatchInto(
    FILES.evaluate,
    source,
    `an element of ${echoInput(stmt.name)}`,
    cell,
    value.value,
    "an array's length is part of its type, so the element cannot take a value of another length.",
    "assign an array with the same number of elements, so the element keeps its length.",
  );
  if (lengths !== undefined) return err(lengths);

  const dropped = dropReplaced(cell);
  if (!dropped.ok) return dropped;

  storeInto(cell, value.value);
  return ok(scope);
}
