// The values an expression may have, as far as the checker knows them before the run, and the record of them for a let that is not
// mut. Such a name keeps the value of its initializer, so after let x = 5U8, x is not only a U8 but is 5. It also records the range of
// each plain number, which says whether arithmetic on it stays within the safe integer range, and which member of a union takes it.
import { ExprKind, StatementKind, type Expr, type LetStatement } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import type { Range } from "../../types/base/plain.ts";
import { refinedKey } from "../signature/name-keys.ts";
import { isNameFacts, type NameKinds } from "../signature/signature.ts";
import { hull, keepRange, plainRange, SAFE } from "../../types/base/plain.ts";
import { isQuery } from "../../state/query.ts";
import { RANGES, ValueKind, isScalarKind, isSizedKind, type Kind } from "../../types/base/kinds.ts";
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
  if (!isNameFacts(entry)) return whole;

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
  const whole = kind === ValueKind.Number ? SAFE : bounds === undefined ? undefined : { lo: bounds[0], hi: bounds[1] };
  if (stmt.mutable === true || whole === undefined) return kinds;

  const known = kind === ValueKind.Number ? plainRange(stmt.value) ?? whole : rangeOf(stmt.value, before, whole);
  if (known.lo <= whole.lo && known.hi >= whole.hi) return kinds;

  const current = kinds.get(refinedKey(stmt.name));
  const held = isNameFacts(current) ? current : { refined: [] };

  return new Map(kinds).set(refinedKey(stmt.name), { ...held, known });
}

const inRange = new WeakSet<Expr>();
const notProven = new WeakSet<Expr>();

/** Whether every check of the arithmetic proved its plain result within the safe integer range. */
export function provenSafe(expr: Expr): boolean {
  return inRange.has(expr) && !notProven.has(expr);
}

/** Whether any value of a yield can leave the block in place of its result. */
function hasYield(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  if ("kind" in node && node.kind === StatementKind.Yield) return true;

  return Object.values(node).some(hasYield);
}

/**
 * The result of plain arithmetic, before it is cut to the safe integer range. A quotient is never larger than its dividend, so an
 * unknown one is in the range. Undefined for an operator that is not arithmetic, or when nothing is known.
 */
export function plainSpan(expr: Expr): Range | undefined {
  if (expr.kind !== ExprKind.Binary) return undefined;

  const a = plainRange(expr.left) ?? SAFE;
  const b = plainRange(expr.right) ?? SAFE;
  if (expr.op !== Operator.Divide) return combined(expr.op, a, b);
  if (a.lo !== a.hi || b.lo !== b.hi || b.lo === 0n) return SAFE;

  return { lo: a.lo / b.lo, hi: a.lo / b.lo };
}

/** The range of a plain number expression, from the ranges recorded for its parts and what the names hold. */
function found(expr: Expr, kinds: NameKinds): Range {
  if (expr.kind === ExprKind.Literal) return { lo: expr.value, hi: expr.value };
  if (expr.kind === ExprKind.Identifier) return nameRange(expr.name, kinds, SAFE);
  if (expr.kind === ExprKind.If) return hull([plainRange(expr.thenBranch), plainRange(expr.elseBranch)]);
  if (expr.kind === ExprKind.Match) return hull(expr.arms.map((arm) => plainRange(arm.value)));
  if (expr.kind === ExprKind.Block) return hasYield(expr.statements) ? SAFE : plainRange(expr.result) ?? SAFE;

  const span = plainSpan(expr);
  return span === undefined ? SAFE : clamped(span, SAFE);
}

/** Records the range of an expression that is a plain number. A query of kinds records nothing, since the check has already. */
export function recordPlain(expr: Expr, kind: Kind | undefined, kinds: NameKinds): void {
  if (kind !== ValueKind.Number || isQuery()) return;

  const span = plainSpan(expr);
  if (span !== undefined) (span.lo >= SAFE.lo && span.hi <= SAFE.hi ? inRange : notProven).add(expr);

  keepRange(expr, found(expr, kinds));
}
