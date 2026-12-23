// The values an expression may have, as far as the checker knows them before the run, and the record of them for a let that is not
// mut. Such a name keeps the value of its initializer, so after let x = 5U8, x is not only a U8 but is 5.
import { ExprKind, type Expr, type LetStatement } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { refinedKey } from "../signature/name-keys.ts";
import { isRefinedLet, type NameKinds, type Range } from "../signature/signature.ts";
import { RANGES, isScalarKind, isSizedKind, type Kind } from "../../types/base/kinds.ts";
import { spanOf } from "../../types/refinement/implies.ts";

/** The range of a sum or difference, cut to its type, since a value outside it stops the run before it is used. */
function clamped(lo: bigint, hi: bigint, whole: Range): Range {
  return { lo: lo < whole.lo ? whole.lo : lo, hi: hi > whole.hi ? whole.hi : hi };
}

/** The range a name's refinements leave it. */
function nameRange(name: string, kinds: NameKinds, whole: Range): Range {
  const entry = kinds.get(refinedKey(name));
  if (!isRefinedLet(entry)) return whole;

  const spans = entry.refined.map((refinement) => spanOf(refinement, whole.lo, whole.hi));

  return [...spans, entry.known ?? whole].reduce((range: Range, { lo, hi }) => ({ lo: lo > range.lo ? lo : range.lo, hi: hi < range.hi ? hi : range.hi }), whole);
}

/** The range of an expression of a type whose whole range is given: exact for a literal, narrowed for a refined name and a sum or difference. */
export function rangeOf(expr: Expr, kinds: NameKinds, whole: Range): Range {
  if (expr.kind === ExprKind.Literal) return { lo: expr.value, hi: expr.value };
  if (expr.kind === ExprKind.Identifier) return nameRange(expr.name, kinds, whole);
  if (expr.kind !== ExprKind.Binary || (expr.op !== Operator.Plus && expr.op !== Operator.Minus)) return whole;

  const left = rangeOf(expr.left, kinds, whole);
  const right = rangeOf(expr.right, kinds, whole);

  return expr.op === Operator.Plus ? clamped(left.lo + right.lo, left.hi + right.hi, whole) : clamped(left.lo - right.hi, left.hi - right.lo, whole);
}

/**
 * The kinds after a let, with the range of its initializer recorded when the name is a sized one that is not mut. before holds the
 * names the initializer is read with, since the let may shadow one of them.
 */
export function knownValue(kinds: NameKinds, stmt: LetStatement, kind: Kind | undefined, before: NameKinds): NameKinds {
  const bounds = kind !== undefined && isScalarKind(kind) && isSizedKind(kind) ? RANGES.get(kind) : undefined;
  if (stmt.mutable === true || bounds === undefined) return kinds;

  const whole = { lo: bounds[0], hi: bounds[1] };
  const known = rangeOf(stmt.value, before, whole);
  if (known.lo <= whole.lo && known.hi >= whole.hi) return kinds;

  const current = kinds.get(refinedKey(stmt.name));
  const held = isRefinedLet(current) ? current : { refined: [] };

  return new Map(kinds).set(refinedKey(stmt.name), { ...held, known });
}
