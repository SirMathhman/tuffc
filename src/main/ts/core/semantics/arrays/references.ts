import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { elementCell, indexValue, type DropReplaced, type EvaluateExpr } from "./evaluate-array.ts";
import { writeFault } from "./assign-element.ts";
import { isArrayKind, isStructKind, kindName, movesOnRead, sliceKind } from "../types/base/kinds.ts";
import { isRefValue, type RefValue, type Value } from "../types/base/operate.ts";
import {
  isAggregateCell,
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
} from "../state/scope.ts";
import type { AssignDerefStatement, DerefExpr, Expr, RefExpr, SliceRange } from "../../syntax/base/ast.ts";
import { placeText } from "../../syntax/base/access.ts";
import { isReceiverName } from "../../syntax/nodes/ast-kinds.ts";
import { eachResult } from "../../diagnostics/result-loops.ts";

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
  return eachResult(expr.indexes, (index) => {
    while (isRefCell(cell)) {
      writable = cell.kind.writable;
      cell = cell.target;
    }

    return elementCell(source, cell, [{ index }], scope, evaluateExpr).andThen((element) => {
      cell = element;
      return ok(undefined);
    });
  }).map(() => ({ cell, writable }));
}

/**
 * The error for a range outside its array. A range of an array or a slice is proven before the run, so the evaluator reaching this
 * error is a fault of tuffc.
 */
function rangeOutside(source: string, start: bigint, end: bigint, length: bigint): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.InternalError,
    FILES.evaluate,
    echoInput(source),
    `the range ${start}..${end} is outside the array, which has ${length} elements, although the checker proves every range before the run`,
    "a range is refused before the run unless both its ends are proven within the length, so the evaluator should not reach this.",
    "report the source as a bug in tuffc.",
  );
}

/**
 * The slice of the array at a place: a view that shares the cells of the elements in the range, so a write through it changes
 * the array. It is writable when the place is.
 */
function sliceOf(source: string, place: Place, range: SliceRange, scope: Scope, evaluateExpr: EvaluateExpr): Result<Place, InterpretTuffError> {
  let { cell, writable } = place;
  while (isRefCell(cell)) {
    writable = cell.kind.writable;
    cell = cell.target;
  }
  if (!isAggregateCell(cell) || !isArrayKind(cell.kind)) {
    return err(misuse(FILES.evaluate, source, `a range is taken of ${kindName(cell.kind)}, which is not an array`, "a slice is part of an array.", "take a range of an array, such as &a[0..2]."));
  }

  const length = BigInt(cell.elements.length);
  const kind = sliceKind(cell.kind);
  return rangeEnd(source, range.start, 0n, scope, evaluateExpr).andThen((start) => rangeEnd(source, range.end, length, scope, evaluateExpr).andThen((end) => {
    if (start < 0n || start > end || end > length) {
      return err(rangeOutside(source, start, end, length));
    }

    const elements = cell.elements.slice(Number(start), Number(end));
    return ok({ cell: { kind, elements }, writable });
  }));
}

/** The position an end of a range gives, or the default when it is not written. */
function rangeEnd(source: string, end: Expr | undefined, missing: bigint, scope: Scope, evaluateExpr: EvaluateExpr): Result<bigint, InterpretTuffError> {
  if (end === undefined) return ok(missing);

  const value = evaluateExpr(source, end, scope);
  return value.andThen((valueValue) => indexValue(source, valueValue));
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

  return placeOf(source, expr, scope, evaluateExpr).andThen((place) => (expr.range === undefined ? ok(place) : sliceOf(source, place, expr.range, scope, evaluateExpr)).andThen(({ cell, writable }) => {
    if (expr.writable && !writable) {
      return err(writeFault(source, expr.name, "is not mut and does not reach this place through a &mut reference, so it cannot be borrowed with &mut"));
    }

    return ok({ kind: { referent: cell.kind, writable: expr.writable }, target: cell });
  }));
}

/**
 * The error for a * chain that the checker refuses before the run, so the evaluator reaching it is a fault of tuffc.
 * The checker owns the user's error; this only stops a run that the checker should have refused.
 */
function derefFault(source: string, target: string, cause: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.InternalError,
    FILES.evaluate,
    echoInput(source),
    `the * chain on "${target}" ${cause}, although the checker refuses that chain before the run`,
    "a * chain the checker refuses before the run is never run, so the evaluator should not reach this.",
    "report the source as a bug in tuffc.",
  );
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
  return value.andThen((valueValue) => {
    const notReference = derefFault(source, placeText(operand), "reaches a value that is not a reference, so it cannot be dereferenced");
    if (!isRefValue(valueValue)) return err(notReference);

    let cell = valueValue.target;
    let writable = valueValue.kind.writable;
    for (let level = 1; level < levels; level++) {
      if (!isRefCell(cell)) return err(notReference);

      writable = cell.kind.writable;
      cell = cell.target;
    }

    return ok({ cell, writable });
  });
}

/** Reads the number that a * chain reaches. The chain must end at a number, not a reference, an array, or a struct. */
export function evaluateDeref(
  source: string,
  expr: DerefExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  return follow(source, expr.operand, expr.levels, scope, evaluateExpr).andThen(({ cell }) => {
    // The check before the run refuses a value that moves, so this copies the value that is read.
    if (movesOnRead(cell.kind) || (isRefCell(cell) && cell.kind.writable === true)) {
      return err(derefFault(source, placeText(expr.operand), `reaches ${isStructKind(cell.kind) ? "a struct" : "an array"} that is not copy, so it would move out of a reference`));
    }

    return ok(valueOf(cell));
  });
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
  dropReplaced: DropReplaced,
): Result<Scope, InterpretTuffError> {
  return follow(source, stmt.target, stmt.levels, scope, evaluateExpr).andThen(({ cell, writable }) => {
    const name = echoInput(placeText(stmt.target));
    const stars = echoInput("*".repeat(stmt.levels));
    if (!writable) return err(derefFault(source, placeText(stmt.target), "reaches a shared reference, which cannot be written through"));
    // A copy array or struct is written whole, as in Rust; one that is not copy would drop the value it replaces, which is refused before the run.
    if (movesOnRead(cell.kind) && !isRefCell(cell)) {
      return err(derefFault(source, placeText(stmt.target), `reaches ${isStructKind(cell.kind) ? "a struct" : "an array"} that is not copy, which cannot be written through *`));
    }

    const value = evaluateExpr(source, stmt.value, scope);
    return value.andThen((valueValue) => {
      if (isRefCell(cell) && !isRefValue(valueValue)) {
        return err(derefFault(source, placeText(stmt.target), "ends at a reference, so a number cannot be written into it"));
      }

      const mismatch = mismatchInto(
        FILES.evaluate,
        source,
        `the value reached through ${stars}${name}`,
        cell,
        valueValue,
        "the name holds one type, and the new value has another.",
        `assign a value of type ${kindName(cell.kind)}, or declare a new name with let.`,
      );
      if (mismatch !== undefined) return err(mismatch);

      const lengths = lengthMismatchInto(
        FILES.evaluate,
        source,
        `the value reached through ${stars}${name}`,
        cell,
        valueValue,
        "an array's length is part of its type, so a value with another length cannot be stored there.",
        "assign a reference to an array with the same number of elements, or declare a new name with let.",
      );
      if (lengths !== undefined) return err(lengths);

      return dropReplaced(cell).andThen(() => {
        storeInto(cell, valueValue);
        return ok(scope);
      });
    });
  });
}
