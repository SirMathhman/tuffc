// The static proof that an element access is in range. For NAME[index], the index must be a number below the length of the array,
// and for a range each end must be at most that length. A literal below the length proves it, and so does a refined name whose
// refinement implies it, or a name that an if narrowed by i < NAME.length. Any other index is refused before the run.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, Relation, type Accessor, type Expr, type Refinement, type SliceRange } from "../../syntax/base/ast.ts";
import { referentOf } from "../arrays/kind-lengths.ts";
import { mutableKey, refinedKey } from "../calls/signature/name-keys.ts";
import { isRefinedLet, variableKind, type NameKinds } from "../calls/signature/signature.ts";
import { fieldKind } from "./check-struct.ts";
import { isArrayKind, isScalarKind, isSizedKind, suffixOf, type ArrayKind, type Kind } from "../types/base/kinds.ts";
import { impliesRefinement } from "../types/refinement/implies.ts";
import { isQuery } from "../state/query.ts";

/** What a proof must show: that the index is below the length, or that an end of a range is at most the length. */
export enum Bound {
  Below = "below",
  Within = "within",
}

/** The length of an array whose type gives it. A slice's length is not part of its type, so it has none. */
function lengthOf(array: ArrayKind): number | undefined {
  return array.slice === true ? undefined : array.length;
}

/** Whether a literal index is in range: below the length, or at most it for the end of a range. */
function literalProven(value: bigint, length: number, bound: Bound): boolean {
  return bound === Bound.Below ? value < BigInt(length) : value <= BigInt(length);
}

/** Whether the refinements of a name, which the checker holds for an index, imply the bound of an array of the given length. */
function refinementProven(index: string, length: number, bound: Bound, kinds: NameKinds): boolean {
  const entry = kinds.get(refinedKey(index));
  const held = variableKind(kinds, index);
  if (!isRefinedLet(entry) || held === undefined || !isScalarKind(held) || !isSizedKind(held)) return false;

  const wanted: Refinement = { relation: bound === Bound.Below ? Relation.Less : Relation.LessEqual, value: BigInt(length) };
  return entry.refined.some((given) => impliesRefinement(given, wanted, suffixOf(held)));
}

/**
 * Whether the index is in range of the array. array is the kind the index applies to, and arrayName names it when the array is a
 * plain name, so that a narrowing by i < arrayName.length can prove it. An unknown array is never proven, but a slice is left to
 * the run, which checks the index against the slice's length.
 */
function proven(array: Kind | undefined, arrayName: string | undefined, index: Expr, bound: Bound, kinds: NameKinds): boolean {
  if (array === undefined || !isArrayKind(array)) return false;
  if (array.slice === true) return true;

  const length = lengthOf(array);
  if (index.kind === ExprKind.Literal) return length !== undefined && literalProven(index.value, length, bound);
  if (index.kind !== ExprKind.Identifier || index.local === true) return false;

  const entry = kinds.get(refinedKey(index.name));
  if (isRefinedLet(entry) && arrayName !== undefined && entry.below?.includes(arrayName) === true) return true;

  return length !== undefined && refinementProven(index.name, length, bound, kinds);
}

/**
 * Whether an if proved the index below the length of a slice. The length of a slice is fixed while its name is not mut, so a
 * narrowing by i < name.length, with the name not mut and the index not mut, holds for every access in the branch.
 */
function sliceBelow(arrayName: string | undefined, index: Expr, kinds: NameKinds): boolean {
  if (arrayName === undefined || kinds.has(mutableKey(arrayName))) return false;
  if (index.kind !== ExprKind.Identifier || index.local === true) return false;

  const entry = kinds.get(refinedKey(index.name));
  return isRefinedLet(entry) && entry.below?.includes(arrayName) === true;
}

/** The plain name of an array expression, which a narrowing can refer to. A this.x or any other expression has none. */
export function arrayNameOf(target: Expr): string | undefined {
  return target.kind === ExprKind.Identifier && target.local !== true ? target.name : undefined;
}

/**
 * The index expressions the checker proved below the length of an array that is not a slice. The compiled code writes such an element
 * without a run-time check. A refused index is removed, so only an index that every check proved is marked.
 */
const provenIndexes = new WeakSet<Expr>();

/** Whether the checker proved the index below the length of an array, so that the compiled code needs no run-time check for it. */
export function isProvenIndex(index: Expr): boolean {
  return provenIndexes.has(index);
}

/** The error for an index that is not proven in range, or undefined when it is, or when the check is a query of kinds. */
export function indexProblem(source: string, array: Kind | undefined, arrayName: string | undefined, index: Expr, bound: Bound, kinds: NameKinds): InterpretTuffError | undefined {
  if (isQuery()) return undefined;
  // A slice keeps its run-time check unless an if proves the index below its length, which the compiled code then trusts.
  if (array !== undefined && isArrayKind(array) && array.slice === true) {
    if (bound === Bound.Below && sliceBelow(arrayName, index, kinds)) provenIndexes.add(index);
    else provenIndexes.delete(index);

    return undefined;
  }
  if (proven(array, arrayName, index, bound, kinds)) {
    if (bound === Bound.Below && array !== undefined && isArrayKind(array) && array.slice !== true) provenIndexes.add(index);

    return undefined;
  }

  provenIndexes.delete(index);

  return interpretError(
    InterpretTuffReason.IndexOutOfRange,
    FILES.check,
    echoInput(source),
    bound === Bound.Below ? "the index of an array is not proven to be below its length before the run" : "the end of a range is not proven to be at most the length of its array before the run",
    "an element is read or written only when its index is in range, and the checker must see that for every index it is given.",
    "index with a literal below the array's length, or with a name refined to be below it, or inside if (i < a.length) when i is not mut.",
  );
}

/**
 * Proves each index step of a path, from a root name whose kind is rootKind, and gives the kind the path reaches. A step into a
 * struct field reaches that field's kind, and a step that reaches an unknown kind gives undefined, which the next index refuses.
 */
export function provenPath(source: string, rootName: string, rootKind: Kind | undefined, path: readonly Accessor[], kinds: NameKinds): Result<Kind | undefined, InterpretTuffError> {
  let kind = rootKind;
  let name: string | undefined = rootName;
  for (const step of path) {
    const target = referentOf(kind);
    if ("index" in step) {
      const problem = indexProblem(source, target, name, step.index, Bound.Below, kinds);
      if (problem !== undefined) return err(problem);

      kind = target !== undefined && isArrayKind(target) ? target.element : undefined;
    } else {
      const field = fieldKind(source, target, step.field, kinds);
      kind = field.ok ? field.value : undefined;
    }

    name = undefined;
  }

  return ok(kind);
}

/**
 * Proves the ends of a range over the array it takes a part of. Each end is at most the length. When both ends are given, the
 * start must be at most the end, which is proven only when both are literals.
 */
export function rangeProblem(source: string, array: Kind | undefined, arrayName: string | undefined, range: SliceRange, kinds: NameKinds): InterpretTuffError | undefined {
  const { start, end } = range;
  for (const bound of [start, end]) {
    const problem = bound === undefined ? undefined : indexProblem(source, array, arrayName, bound, Bound.Within, kinds);
    if (problem !== undefined) return problem;
  }

  const ordered = start?.kind === ExprKind.Literal && end?.kind === ExprKind.Literal ? start.value <= end.value : start === undefined || end === undefined;
  if (ordered || isQuery()) return undefined;

  return interpretError(
    InterpretTuffReason.IndexOutOfRange,
    FILES.check,
    echoInput(source),
    "the start of a range is not proven to be at most its end before the run",
    "a range takes the elements from its start up to its end, which is empty only when the start is at most the end.",
    "write both ends as literals, such as a[1..3], with the start at most the end.",
  );
}
