// Narrows an index by the condition i < NAME.length of an if. In the then-branch the index is below the length of NAME, which is
// fixed by its type, so an access NAME[i] is in range. The else-branch of i >= NAME.length has the same fact, which is what an if
// that returns early leaves for the rest of its block. Only an index that is not mut takes the fact, since nothing assigns it again.
import { ExprKind, type Expr } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { mutableKey, refinedKey } from "../signature/name-keys.ts";
import { isRefinedLet, variableKind, type NameKinds } from "../signature/signature.ts";
import { ValueKind } from "../../types/base/kinds.ts";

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
