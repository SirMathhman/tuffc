// What the checker knows about the length of NAME. The condition i < NAME.length of an if narrows an index: in the then-branch the
// index is below the length of NAME, so an access NAME[i] is in range. The else-branch of i >= NAME.length has the same fact, which is what an if
// that returns early leaves for the rest of its block. Only an index that is not mut takes the fact, since nothing assigns it again.
// A slice has no length in its type, so the fewest elements it can have is also kept: from its let, or from a comparison of
// NAME.length with a literal.
import { ExprKind, Relation, type Expr, type LetStatement, type RefExpr } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { mutableKey, refinedKey } from "../signature/name-keys.ts";
import { isRefinedLet, variableKind, type NameKinds } from "../signature/signature.ts";
import { referentOf } from "../../arrays/kind-lengths.ts";
import { isArrayKind, isRefKind, ValueKind, type Kind } from "../../types/base/kinds.ts";

/**
 * The kinds in the branch of an if whose condition is i < NAME.length, or i >= NAME.length in the else-branch, with NAME recorded as
 * an array that i is below. The kinds are returned as they are when the condition gives no such fact.
 */
export function narrowBelow(kinds: NameKinds, condition: Expr, isThen: boolean, original: NameKinds): NameKinds {
  if (condition.kind !== ExprKind.Binary || condition.op !== (isThen ? Operator.Less : Operator.GreaterEqual)) return kinds;

  const { left, right } = condition;
  if (left.kind !== ExprKind.Identifier || left.local === true) return kinds;
  if (right.kind !== ExprKind.Field || right.name !== "length" || right.target.kind !== ExprKind.Identifier || right.target.local === true) return kinds;

  const index = left.name;
  const held = variableKind(kinds, index);
  if (held !== ValueKind.Number && held !== ValueKind.USize) return kinds;
  if (original.has(mutableKey(index))) return kinds;

  const current = kinds.get(refinedKey(index));
  const refined = isRefinedLet(current) ? current.refined : [];
  const below = isRefinedLet(current) ? current.below ?? [] : [];
  return new Map(kinds).set(refinedKey(index), { ...(isRefinedLet(current) ? current : {}), refined, below: [...below, right.target.name] });
}

/**
 * Whether the length of the array or slice NAME holds stays the same. A mut name may be assigned another slice, and so may what a
 * reference to a reference reaches, by a write through it.
 */
export function lengthFixed(name: string, kinds: NameKinds): boolean {
  const kind = variableKind(kinds, name);
  return !kinds.has(mutableKey(name)) && !(kind !== undefined && isRefKind(kind) && kind.referent !== undefined && isRefKind(kind.referent));
}

/** The fewest elements NAME can have: its length when its type gives one, or else what was seen or tested. */
export function minLengthOf(name: string, kinds: NameKinds): number | undefined {
  const typed = typedLength(variableKind(kinds, name));
  if (typed !== undefined) return typed;

  const entry = kinds.get(refinedKey(name));
  return lengthFixed(name, kinds) && isRefinedLet(entry) ? entry.minLength : undefined;
}

/** The kinds with NAME recorded to have at least length elements, when that says more than was known. */
export function withMinLength(kinds: NameKinds, name: string, length: number): NameKinds {
  const current = kinds.get(refinedKey(name));
  const held = isRefinedLet(current) ? current : { refined: [] };
  if (length <= (held.minLength ?? 0)) return kinds;

  return new Map(kinds).set(refinedKey(name), { ...held, minLength: length });
}

/** The fewest elements that a comparison NAME.length RELATION value leaves, or undefined when it says nothing. */
export function lengthFrom(relation: Relation, value: number): number | undefined {
  if (relation === Relation.Greater) return value + 1;
  if (relation === Relation.GreaterEqual || relation === Relation.Equal) return value;

  return relation === Relation.NotEqual && value === 0 ? 1 : undefined;
}

/**
 * The kinds after a let that is not mut, with the length of its value recorded when the checker sees it. before holds the names the
 * value is read with, since the let may shadow one of them.
 */
export function knownLength(kinds: NameKinds, stmt: LetStatement, kind: Kind | undefined, before: NameKinds): NameKinds {
  if (stmt.mutable === true) return kinds;

  const length = typedLength(kind) ?? valueLength(stmt.value, before);
  return length === undefined ? kinds : withMinLength(kinds, stmt.name, length);
}

/** The length that the type of an array, or of a reference to one, gives. A slice's type gives none. */
function typedLength(kind: Kind | undefined): number | undefined {
  const array = referentOf(kind);
  return array !== undefined && isArrayKind(array) && array.slice !== true ? array.length : undefined;
}

/** The length of a value whose type leaves it out: a name whose length is known, or a range of an array. */
function valueLength(value: Expr, kinds: NameKinds): number | undefined {
  if (value.kind === ExprKind.Identifier) return value.local === true ? undefined : minLengthOf(value.name, kinds);

  return value.kind === ExprKind.Ref && value.range !== undefined ? rangeLength(value, kinds) : undefined;
}

/** The fewest elements of &NAME[index]...[start..end], when its ends are literals or left out. */
function rangeLength(ref: RefExpr, kinds: NameKinds): number | undefined {
  const { start, end } = ref.range ?? {};
  if (start !== undefined && start.kind !== ExprKind.Literal) return undefined;

  const from = start === undefined ? 0 : Number(start.value);
  if (end !== undefined) return end.kind === ExprKind.Literal ? Number(end.value) - from : undefined;

  let kind = variableKind(kinds, ref.name);
  for (let step = 0; step < ref.indexes.length; step += 1) {
    const array = referentOf(kind);
    kind = array !== undefined && isArrayKind(array) ? array.element : undefined;
  }

  const whole = ref.indexes.length === 0 ? minLengthOf(ref.name, kinds) : typedLength(kind);
  return whole === undefined ? undefined : whole - from;
}
