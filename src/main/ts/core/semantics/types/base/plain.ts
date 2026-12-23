// What the check found of each plain number: the range its value is in. A range within the safe integer range needs no check of the
// run, and a union takes a plain number only when the range leaves one member to take it.
import type { Expr } from "../../../syntax/base/ast.ts";
import { RANGES, isSizedKind, type Kind, type ValueKind } from "./kinds.ts";

/** The smallest and largest value an expression may have. */
export interface Range {
  readonly lo: bigint;
  readonly hi: bigint;
}

/** The range of every plain number, since one outside it stops the run. */
export const SAFE: Range = { lo: BigInt(Number.MIN_SAFE_INTEGER), hi: BigInt(Number.MAX_SAFE_INTEGER) };

const plain = new WeakMap<Expr, Range>();
const yielding = new WeakSet<Expr>();

/** Marks a block that a yield can leave, so its result is not the only value it gives. */
export function markYielding(block: Expr): void {
  yielding.add(block);
}

export function isYielding(block: Expr): boolean {
  return yielding.has(block);
}

/** The range the check found for a plain number expression, or undefined for an expression that is not a plain number. */
export function plainRange(expr: Expr): Range | undefined {
  return plain.get(expr);
}

/** The smallest range that holds each of the ranges, where a missing one is every plain number. */
export function hull(ranges: readonly (Range | undefined)[]): Range {
  return ranges.reduce<Range>((all, each = SAFE) => ({ lo: each.lo < all.lo ? each.lo : all.lo, hi: each.hi > all.hi ? each.hi : all.hi }), ranges[0] ?? SAFE);
}

/** Records the range of a plain number expression. One checked more than once may have any of the ranges found. */
export function keepRange(expr: Expr, range: Range): void {
  const held = plain.get(expr);
  plain.set(expr, held === undefined ? range : hull([held, range]));
}

/**
 * The one sized type among the members that takes a plain number of the range: the only one that holds any value of it, when it
 * holds all of them. Undefined when no member or more than one might take the value.
 */
export function soleMember(range: Range, members: readonly Kind[]): ValueKind | undefined {
  const reached = members.flatMap((member) => {
    const bounds = typeof member === "string" ? RANGES.get(member) : undefined;
    return typeof member === "string" && isSizedKind(member) && bounds !== undefined && bounds[0] <= range.hi && bounds[1] >= range.lo ? [{ member, lo: bounds[0], hi: bounds[1] }] : [];
  });
  const [only] = reached;
  return reached.length === 1 && only !== undefined && only.lo <= range.lo && only.hi >= range.hi ? only.member : undefined;
}
