import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { isStructKind, kindName, type Kind } from "../types/base/kinds.ts";
import { type Value } from "../types/base/operate.ts";
import { annotate } from "../types/type-test.ts";
import { fieldCell } from "./field-cell.ts";
import { elementCell, type DropReplaced, type EvaluateExpr } from "./evaluate-array.ts";
import {
  isRefCell,
  lookup,
  lengthMismatchInto,
  mismatchInto,
  storeInto,
  type Binding,
  type MutableCell,
  type Scope,
} from "../state/scope.ts";
import type { Accessor, AssignElementStatement, FieldDecl } from "../../syntax/base/ast.ts";

/** The words for a value and its parts: a struct has fields, and an array has elements. */
interface Words {
  readonly whole: string;
  readonly part: string;
}

/**
 * The error for a write the checker refuses before the run, so the evaluator reaching it is a fault of tuffc. The checker owns the
 * user's error; this only stops a run that the checker should have refused.
 */
export function writeFault(source: string, target: string, cause: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.InternalError,
    FILES.evaluate,
    echoInput(source),
    `the write to a part of "${target}" ${cause}, although the checker refuses that write before the run`,
    "a write the checker refuses before the run is never run, so the evaluator should not reach this.",
    "report the source as a bug in tuffc.",
  );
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

    return element.andThen((elementValue) => targetOf(source, { ...target, cell: elementValue, field: undefined }, rest, scope, evaluateExpr));
  }

  return fieldCell(source, cell, step.field).andThen((found) => {
    const frozen = target.frozen ?? (found.field.mutable ? undefined : step.field);

    return targetOf(source, { ...target, ...found, frozen }, rest, scope, evaluateExpr);
  });
}

/** Stores a value into a field, where a plain number takes a sized field's type. */
function storeField(
  source: string,
  cell: MutableCell,
  field: FieldDecl,
  value: Value,
  dropReplaced: DropReplaced,
): Result<undefined, InterpretTuffError> {
  return annotate(source, field.type, value).andThen((given) => dropReplaced(cell).andThen(() => {
    storeInto(cell, given);
    return ok(undefined);
  }));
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
  return targetOf(source, start, stmt.path, scope, evaluateExpr).andThen((element) => {
    if (!element.writable) return err(writeFault(source, stmt.name, "reaches a place that is not mut and is not reached through a &mut reference"));
    if (element.frozen !== undefined) return err(writeFault(source, stmt.name, `reaches the field "${element.frozen}", which was declared without mut`));

    const value = evaluateExpr(source, stmt.value, scope);
    return value.andThen((valueValue) => {
      const { cell, field } = element;
      if (field !== undefined) {
        const stored = storeField(source, cell, field, valueValue, dropReplaced);

        return stored.map(() => scope);
      }

      const mismatch = mismatchInto(
        FILES.evaluate,
        source,
        `an element of ${echoInput(stmt.name)}`,
        cell,
        valueValue,
        "an element keeps the type of its array, so the new value must have that type.",
        `assign a value of type ${kindName(cell.kind)}, so the element keeps its type.`,
      );
      if (mismatch !== undefined) return err(mismatch);

      const lengths = lengthMismatchInto(
        FILES.evaluate,
        source,
        `an element of ${echoInput(stmt.name)}`,
        cell,
        valueValue,
        "an array's length is part of its type, so the element cannot take a value of another length.",
        "assign an array with the same number of elements, so the element keeps its length.",
      );
      if (lengths !== undefined) return err(lengths);

      return dropReplaced(cell).andThen(() => {
        storeInto(cell, valueValue);
        return ok(scope);
      });
    });
  });
}
