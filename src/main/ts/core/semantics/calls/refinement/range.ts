// The values an expression may have, as far as the checker knows them before the run, and the record of them for a let that is not
// mut. Such a name keeps the value of its initializer, so after let x = 5U8, x is not only a U8 but is 5.
import { ExprKind, type Expr, type LetStatement } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { refinedKey } from "../signature/name-keys.ts";
import { isRefinedLet, type NameKinds, type Range } from "../signature/signature.ts";
import { RANGES, isScalarKind, isSizedKind, type Kind } from "../../types/base/kinds.ts";
import { spanOf } from "../../types/refinement/implies.ts";

/** The range of a sum, difference or product of two ranges, or undefined for another operator. */
export function combined(op: Operator, a: Range, b: Range): Range | undefined {
  if (op === Operator.Plus) return { lo: a.lo + b.lo, hi: a.hi + b.hi };
  if (op === Operator.Minus) return { lo: a.lo - b.hi, hi: a.hi - b.lo };
  if (op !== Operator.Times) return undefined;

  const corners = [a.lo * b.lo, a.lo * b.hi, a.hi * b.lo, a.hi * b.hi];
  return { lo: corners.reduce((least, each) => (each < least ? each : least)), hi: corners.reduce((most, each) => (each > most ? each : most)) };
}

/** The range cut to its type, since a value outside it stops the run before it is used. */
function clamped(range: Range, whole: Range): Range {
  return { lo: range.lo < whole.lo ? whole.lo : range.lo, hi: range.hi > whole.hi ? whole.hi : range.hi };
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
  if (expr.kind !== ExprKind.Binary) return whole;

  const span = combined(expr.op, rangeOf(expr.left, kinds, whole), rangeOf(expr.right, kinds, whole));
  return span === undefined ? whole : clamped(span, whole);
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
