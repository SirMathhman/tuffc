// The static rules for array literals, repeated arrays, and indexes.
import { intoProblem } from "../../types/type-test.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { ExprKind, TypeKind, type ArrayExpr, type ArrayType, type Expr, type IndexExpr, type RepeatCount, type TypeExpr } from "../../../syntax/base/ast.ts";
import type { InferKind, NameKinds } from "../../calls/signature/signature.ts";
import { recordKind } from "../../state/query.ts";
import { Bound, arrayNameOf, indexProblem } from "../../calls/refinement/index-proof.ts";
import { aKind, compatibleKinds, isArrayKind, isRefKind, joinKind, movesOnRead, ValueKind, type Kind } from "../../types/base/kinds.ts";
import { kindOfType } from "../../types/type-test.ts";
import { annotationMismatch, referentOf, sameLengths, typeMismatch, withoutLengths } from "../../arrays/kind-lengths.ts";
import { allResults, eachResult } from "../../../diagnostics/result-loops.ts";

/** The kind of [value; length]: the value is read once and copied, so its type must be one that is copied. */
export function inferRepeat(source: string, expr: ArrayExpr, repeat: RepeatCount, kinds: NameKinds, inferKind: InferKind): Result<Kind | undefined, InterpretTuffError> {
  const [value] = expr.elements;
  if (value === undefined) return ok(undefined);

  return inferKind(source, value, kinds).andThen((element) => repeatedKind(source, element, repeat));
}

function repeatedKind(source: string, element: Kind | undefined, repeat: RepeatCount): Result<Kind | undefined, InterpretTuffError> {
  if (element === undefined) return ok(undefined);
  if (movesOnRead(element)) {
    return err(typeMismatch(source, `[value; length] repeats ${aKind(element)}, which is moved and not copied`, "each element is a copy of the value, so the value must have a type that is copied.", "repeat a number, a boolean, or a value of a copy type, or write each element, such as [a, b]."));
  }
  if (isRefKind(element) && element.writable === true) {
    return err(typeMismatch(source, `[value; length] repeats ${aKind(element)}, a mutable reference that would be copied into every element`, "each element is a copy of the value, so the value must not be a &mut.", "repeat a shared reference, or write each element, such as [&mut a, &mut b]."));
  }

  return ok(repeat.param === undefined ? { element, length: Number(repeat.count) } : { element, lengthParam: repeat.param });
}

/** The kind of a let's value. An array literal under an array annotation is checked element by element. */
export function letValueKind(source: string, value: Expr, annotation: TypeExpr | undefined, kinds: NameKinds, inferKind: InferKind): Result<Kind | undefined, InterpretTuffError> {
  if (annotation?.kind === TypeKind.Array && value.kind === ExprKind.Array && value.repeat === undefined) return recorded(value, checkAnnotatedArray(source, value.elements, annotation, kinds, inferKind));

  return inferKind(source, value, kinds);
}

/** Records the kind found for an array literal, which is checked here and not by inferKind. */
function recorded(expr: Expr, kind: Result<Kind, InterpretTuffError>): Result<Kind, InterpretTuffError> {
  kind.ifPresent((kindValue) => {
    recordKind(expr, kindValue);
  });

  return kind;
}

/**
 * Checks an array literal under an array annotation, element by element, as evaluateAnnotatedArray
 * runs it. The result is the kind of the literal, with the annotated element type and its length.
 */
function checkAnnotatedArray(source: string, elements: readonly Expr[], type: ArrayType, kinds: NameKinds, inferKind: InferKind): Result<Kind, InterpretTuffError> {
  const element = kindOfType(type.element);
  return eachResult(elements, (part) => {
    const read = part.kind === ExprKind.Array && part.repeat === undefined && type.element.kind === TypeKind.Array
      ? recorded(part, checkAnnotatedArray(source, part.elements, type.element, kinds, inferKind))
      : inferKind(source, part, kinds);
    return read.andThen((kind) => {
      const problem = intoProblem(source, part, element, kind, compatibleKinds, () => annotationMismatch(source, element, kind));
      return problem === undefined ? ok(undefined) : err(problem);
    });
  }).map(() => ({ element, length: elements.length }));
}

export function inferArray(
  source: string,
  elements: readonly Expr[],
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  return allResults(elements, (expr) => inferKind(source, expr, kinds)).andThen((parts) => joinedArray(source, parts, elements.length));
}

/** The kind of an array literal whose elements have these kinds. */
function joinedArray(source: string, parts: readonly (Kind | undefined)[], length: number): Result<Kind | undefined, InterpretTuffError> {
  const known = parts.flatMap((part) => (part === undefined ? [] : [part]));
  const element = known[0];
  if (element === undefined) return ok(undefined);

  let joined: Kind = element;
  for (const kind of known) {
    const next = joinKind(joined, kind);
    if (next === undefined) {
      return err(
        typeMismatch(
          source,
          `the elements of an array must all have the same type, but one element is ${aKind(kind)} and another is ${aKind(joined)}`,
          "an array holds elements of one type, and this element has another.",
          "make every element the same type, such as [1, 2, 3].",
        ),
      );
    }

    joined = next;
  }

  // The element kind keeps its lengths only when every element has the same lengths.
  const uniform = parts.every((part) => part !== undefined && sameLengths(part, element));
  return ok({ element: uniform ? joined : withoutLengths(joined), length });
}

/** The kind of target[index]: the element kind of an array, when the array's kind is known. */
export function inferIndex(
  source: string,
  expr: IndexExpr,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  const target = inferKind(source, expr.target, kinds);
  return target.andThen((targetValue) => {
    const index = inferKind(source, expr.index, kinds);
    return index.andThen((indexValue) => {
      if (indexValue !== undefined && indexValue !== ValueKind.Number && indexValue !== ValueKind.USize) {
        return err(
          typeMismatch(
            source,
            `the index is ${aKind(indexValue)}, but a number is required`,
            "the index selects an element by its position, and a position is a number.",
            "use a number as the index, such as a[0] or a[i + 1].",
          ),
        );
      }

      const indexed = referentOf(targetValue);
      if (indexed !== undefined && !isArrayKind(indexed)) {
        return err(
          typeMismatch(
            source,
            `[] needs an array, but the value indexed is ${aKind(indexed)}`,
            "only an array can be indexed, and this value is not one.",
            "index an array, such as let a = [1, 2]; a[0].",
          ),
        );
      }

      const unproven = indexProblem(source, indexed, arrayNameOf(expr.target), expr.index, Bound.Below, kinds);
      if (unproven !== undefined) return err(unproven);

      return ok(indexed === undefined || !isArrayKind(indexed) ? undefined : indexed.element);
    });
  });
}
