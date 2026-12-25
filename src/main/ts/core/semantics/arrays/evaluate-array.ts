import { isLeaving } from "../types/exit-signals.ts";
import { movedReads } from "../types/move-reads.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { aKind, isArrayKind, joinKind, type Kind, ValueKind } from "../types/base/kinds.ts";
import { isRefValue, isTyped, type Value } from "../types/base/operate.ts";
import {
  isAggregateCell,
  isRefCell,
  lookup,
  toCell,
  unknownName,
  valueOf,
  type MutableCell,
  type Scope,
} from "../state/scope.ts";
import { ExprKind, TypeKind, type Accessor, type ArrayExpr, type ArrayType, type Expr, type RepeatCount, type FieldExpr, type IndexExpr } from "../../syntax/base/ast.ts";
import { kindOfType } from "../types/type-test.ts";
import { accessChain, isFresh } from "../../syntax/base/access.ts";
import { fieldCell } from "./field-cell.ts";
import { eachResult } from "../../diagnostics/result-loops.ts";

/** Drops what a cell holds as its value ends, such as one that an assignment replaces. Passed in so this module does not import the drops. */
export type DropReplaced = (cell: MutableCell) => Result<undefined, InterpretTuffError>;

/**
 * Leaves an expression one of whose parts failed. A return in a part ends the fn that holds the expression, which is never
 * built, so the values already taken for it are dropped, last taken first. Other errors pass on as they are.
 */
export function abandon(failure: InterpretTuffError, taken: readonly Value[], drop: DropReplaced): Result<never, InterpretTuffError> {
  if (!isLeaving(failure)) return err(failure);

  return eachResult([...taken].reverse(), (value) => {
    return drop(toCell(value)).map(() => undefined);
  }).andThen(() => err(failure));
}

/** Evaluates one expression in a scope. Passed in because evaluate calls this module, and this module needs evaluate for its parts. */
export type EvaluateExpr = (
  source: string,
  expr: Expr,
  scope: Scope,
) => Result<Value, InterpretTuffError>;

function typeMismatch(source: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.evaluate, echoInput(source), cause, why, fix);
}

/**
 * Evaluates an array literal under an array annotation, such as let a: [U8 | Bool; 2] = [1U8, true];.
 * Each element is taken on its own, so the elements may differ in type as the annotation allows.
 * The caller annotates the result, which checks the elements against the type.
 */
export function evaluateAnnotatedArray(
  source: string,
  elements: readonly Expr[],
  type: ArrayType,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
  drop: DropReplaced,
): Result<Value, InterpretTuffError> {
  const values: Value[] = [];
  return eachResult(elements, (element) => {
    const value = element.kind === ExprKind.Array && element.repeat === undefined && type.element.kind === TypeKind.Array
      ? evaluateAnnotatedArray(source, element.elements, type.element, scope, evaluateExpr, drop)
      : evaluateExpr(source, element, scope);
    return value.match<Result<undefined, InterpretTuffError>>(
      (valueValue) => {
        values.push(valueValue);
        return ok(undefined);
      },
      (error) => abandon(error, values, drop),
    );
  }).map(() => ({ kind: { element: kindOfType(type.element), length: Number(type.length) }, elements: values }));
}

/** Evaluates [value; length]. The value runs once. */
export function evaluateRepeat(source: string, expr: ArrayExpr, repeat: RepeatCount, scope: Scope, evaluateExpr: EvaluateExpr): Result<Value, InterpretTuffError> {
  const [element] = expr.elements;
  const given = repeat.param === undefined ? undefined : scope.typeArgs.get(repeat.param);
  const count = given?.kind === TypeKind.Length ? given.length : repeat.count;
  if (element === undefined || count === 0n) {
    return err(typeMismatch(source, `the length parameter "${repeat.param ?? ""}" of a repeated array is 0 or not given`, "an array holds at least one element.", "give the call a length of at least 1, such as f<I32, 3>(0)."));
  }

  const value = evaluateExpr(source, element, scope);
  return value.andThen((valueValue) => {
    const elements: Value[] = [];
    for (let index = 0n; index < count; index++) {
      elements.push(valueValue);
    }

    return ok({ kind: { element: valueValue.kind, length: elements.length }, elements });
  });
}

/** Evaluates an array literal. Every element must have the type of the first element. */
export function evaluateArray(
  source: string,
  elements: readonly Expr[],
  scope: Scope,
  evaluateExpr: EvaluateExpr,
  drop: DropReplaced,
): Result<Value, InterpretTuffError> {
  let values: readonly Value[] = [];
  let joined: Kind | undefined;
  const gathered = eachResult(elements, (element) => evaluateExpr(source, element, scope).match<Result<undefined, InterpretTuffError>>(
    (value) => {
      const first = values[0];
      const next = joined === undefined ? value.kind : joinKind(joined, value.kind);
      if (first !== undefined && next === undefined) {
        return err(
          typeMismatch(
            source,
            `the elements of an array must all have the same type, but element ${values.length + 1} is ${aKind(value.kind)} and element 1 is ${aKind(first.kind)}`,
            "an array holds elements of one type, and this element has a different type.",
            `make every element the same type, such as [1, 2, 3], or put arrays of one element type in an array of arrays.`,
          ),
        );
      }

      joined = next;
      values = [...values, value];
      return ok(undefined);
    },
    (error) => abandon(error, values, drop),
  ));
  return gathered.andThen(() => wholeArray(source, values, joined));
}

/** The array that the elements of a literal give, once all have run. */
function wholeArray(source: string, values: readonly Value[], joined: Kind | undefined): Result<Value, InterpretTuffError> {
  const first = values[0];
  if (first === undefined) {
    return err(
      typeMismatch(
        source,
        "an array has no elements, where at least one is required",
        "an array needs an element to take its type from, and there is none.",
        "write at least one element between the brackets, such as [1, 2].",
      ),
    );
  }

  return ok({ kind: { element: joined ?? first.kind }, elements: values });
}

/**
 * The cell that an index chain starts from: a name's own cell, so a reference
 * reads the array it points to, or a copy of the value of any other expression.
 */
function rootCell(
  source: string,
  root: Expr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<MutableCell, InterpretTuffError> {
  if (root.kind === ExprKind.Identifier) {
    const binding = lookup(scope, root.name);
    if (binding === undefined) return err(unknownName(FILES.evaluate, source, root.name));

    return ok(binding.cell);
  }
  // (*r).x starts from the struct r points to, which is not read as a whole. Any other * is evaluated, and reports itself.
  if (root.kind === ExprKind.Deref) {
    const { operand, levels } = root;
    return evaluateExpr(source, operand, scope).andThen((reference) => {
      let cell = isRefValue(reference) ? reference.target : undefined;
      for (let level = 1; level < levels; level++) cell = cell !== undefined && isRefCell(cell) ? cell.target : undefined;

      return cell !== undefined ? ok(cell) : evaluateExpr(source, root, scope).map((value) => toCell(value));
    });
  }

  return evaluateExpr(source, root, scope).map((value) => toCell(value));
}

/** Reads the part that a chain of [index] and .field selects. Only that part is copied, not the whole value. */
export function evaluateAccess(
  source: string,
  expr: IndexExpr | FieldExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
  dropTemporary: DropReplaced,
): Result<Value, InterpretTuffError> {
  const chain = accessChain(expr);
  const root = rootCell(source, chain.root, scope, evaluateExpr);
  return root.andThen((rootValue) => {
    const element = elementCell(source, rootValue, chain.path, scope, evaluateExpr);
    // A return in an index leaves the expression, and a temporary root ends with it.
    return element.match<Result<Value, InterpretTuffError>>(
      (elementValue) => {
        // A part that a move takes is marked, so the array or struct that held it does not drop it too.
        if (movedReads.has(expr) && isAggregateCell(elementValue)) elementValue.gone = true;

        const value = valueOf(elementValue);
        // A temporary ends once the part is read from it.
        const dropped = isFresh(chain.root) ? dropTemporary(rootValue) : ok(undefined);
        return dropped.map(() => value);
      },
      (error) => isFresh(chain.root) ? abandon(error, [valueOf(rootValue)], dropTemporary) : element,
    );
  });
}

/**
 * The cell of the part that the path selects, from the outside in. Each index is
 * evaluated in the scope, and each must be a number in range.
 */
export function elementCell(
  source: string,
  cell: MutableCell,
  path: readonly Accessor[],
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<MutableCell, InterpretTuffError> {
  const [step, ...rest] = path;
  if (step === undefined) return ok(cell);
  // A step into a reference applies to what it points to.
  if (isRefCell(cell)) return elementCell(source, cell.target, path, scope, evaluateExpr);
  if (!("index" in step)) {
    const found = fieldCell(source, cell, step.field);

    return found.andThen((foundValue) => elementCell(source, foundValue.cell, rest, scope, evaluateExpr));
  }
  if (!isAggregateCell(cell) || !isArrayKind(cell.kind)) {
    return err(
      typeMismatch(
        source,
        `[] needs an array, but the value indexed is ${aKind(cell.kind)}`,
        "only an array can be indexed, and this value is not one.",
        "index an array, such as let a = [1, 2]; a[0].",
      ),
    );
  }

  return evaluateExpr(source, step.index, scope).andThen((evaluated) => indexValue(source, evaluated).andThen((position) => {
    const element = cell.elements[Number(position)];
    if (element === undefined) return err(outOfRange(source, position, cell.elements.length));

    return elementCell(source, element, rest, scope, evaluateExpr);
  }));
}

/** The position an index value selects. The index must be a number. */
export function indexValue(source: string, value: Value): Result<bigint, InterpretTuffError> {
  if (!isTyped(value) || (value.kind !== ValueKind.Number && value.kind !== ValueKind.USize)) {
    return err(
      typeMismatch(
        source,
        `the index is ${aKind(value.kind)}, but a number is required`,
        "the index selects an element by its position, and a position is a number.",
        "use a number as the index, such as a[0] or a[i + 1].",
      ),
    );
  }

  return ok(value.value);
}

/**
 * The error for an index outside the array. An index of an array or a slice is proven before the run, so the evaluator reaching
 * this error is a fault of tuffc.
 */
export function outOfRange(source: string, position: bigint, length: number): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.InternalError,
    FILES.evaluate,
    echoInput(source),
    `index ${position} is outside the array, which has ${length} elements, although the checker proves every index before the run`,
    "an index is refused before the run unless it is proven below the length, so the evaluator should not reach this.",
    "report the source as a bug in tuffc.",
  );
}
