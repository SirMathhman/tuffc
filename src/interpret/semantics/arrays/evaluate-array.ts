import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { aKind, isTyped, sameKind, ValueKind, type Value } from "../types/operate.ts";
import {
  isScalarCell,
  lookup,
  toCell,
  unknownName,
  valueOf,
  type MutableCell,
  type Scope,
} from "../scope.ts";
import { ExprKind, type Expr, type IndexExpr } from "../../syntax/ast.ts";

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

/** An index chain such as a[i][j]: the expression that it starts from, and the indexes from the outside in. */
// eslint-disable-next-line functional/type-declaration-immutability -- the index list is built once from the tree and never mutated
interface IndexChain {
  readonly root: Expr;
  readonly indexes: readonly Expr[];
}

/** Splits an index chain into the expression it starts from and its indexes. */
function indexChain(expr: IndexExpr): IndexChain {
  if (expr.target.kind !== ExprKind.Index) return { root: expr.target, indexes: [expr.index] };

  const inner = indexChain(expr.target);
  return { root: inner.root, indexes: [...inner.indexes, expr.index] };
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

  const value = evaluateExpr(source, root, scope);
  if (!value.ok) return value;

  return ok(toCell(value.value));
}

/** Reads the element that an index chain selects. Only that element is copied, not the whole array. */
export function evaluateIndex(
  source: string,
  expr: IndexExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  const chain = indexChain(expr);
  const root = rootCell(source, chain.root, scope, evaluateExpr);
  if (!root.ok) return root;

  const element = elementCell(source, root.value, chain.indexes, scope, evaluateExpr);
  if (!element.ok) return element;

  return ok(valueOf(element.value));
}

/**
 * The cell of the element that the indexes select, from the outermost array
 * inward. Each index is evaluated in the scope, and each must be a number in range.
 */
export function elementCell(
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
        "index an array, such as let a = [1, 2]; a[0].",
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

/** The position an index value selects. The index must be a number. */
export function indexValue(source: string, value: Value): Result<bigint, InterpretTuffError> {
  if (!isTyped(value) || value.kind !== ValueKind.Number) {
    return err(
      typeMismatch(
        source,
        `the index is ${aKind(value.kind)}, but a number is required`,
        "use a number as the index, such as a[0] or a[i + 1].",
      ),
    );
  }

  return ok(value.value);
}

/** The error for an index outside the array. The positions run from 0 to one less than the length. */
export function outOfRange(source: string, position: bigint, length: number): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.IndexOutOfRange,
    FILES.evaluate,
    echoInput(source),
    `index ${position} is outside the array, which has ${length} elements`,
    `use an index from 0 to ${length - 1}, such as a[0].`,
  );
}
