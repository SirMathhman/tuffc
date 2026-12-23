// Narrows a plain integer name by the condition of an if. In the then-branch the condition holds, so a comparison of the name with
// a literal, or an is test with a refinement, refines the name; in the else-branch its complement does. Only a name that is not
// mut takes a refinement, since nothing assigns it again.
import { ExprKind, Relation, TypeKind, type Expr, type Refinement } from "../../../syntax/ast.ts";
import { Operator } from "../../../syntax/tokenize.ts";
import { RELATIONS } from "../../../syntax/types/parse-refinement.ts";
import { mutableKey, refinedKey } from "../../calls/name-keys.ts";
import { isRefinedLet, variableKind, type NameKinds } from "../../calls/signature.ts";
import { isScalarKind, isSizedKind, suffixOf } from "../../types/kinds.ts";
import { impliesRefinement } from "../../types/refinement/implies.ts";

/** The relation with its sides swapped, as in 0 < x, which is x > 0. */
const FLIPPED: ReadonlyMap<Relation, Relation> = new Map([
  [Relation.Equal, Relation.Equal],
  [Relation.NotEqual, Relation.NotEqual],
  [Relation.Less, Relation.Greater],
  [Relation.LessEqual, Relation.GreaterEqual],
  [Relation.Greater, Relation.Less],
  [Relation.GreaterEqual, Relation.LessEqual],
]);

/** The relation that holds where the given one does not. */
const COMPLEMENT: ReadonlyMap<Relation, Relation> = new Map([
  [Relation.Equal, Relation.NotEqual],
  [Relation.NotEqual, Relation.Equal],
  [Relation.Less, Relation.GreaterEqual],
  [Relation.GreaterEqual, Relation.Less],
  [Relation.LessEqual, Relation.Greater],
  [Relation.Greater, Relation.LessEqual],
]);

/** The kinds inside one branch of an if, with each plain integer name that the condition refines marked by its refinement. */
export function narrowRefined(kinds: NameKinds, condition: Expr, isThen: boolean): NameKinds {
  if (condition.kind === ExprKind.Not) return narrowRefined(kinds, condition.operand, !isThen);
  // Both sides of && hold in the then-branch, and both fail in the else-branch of ||.
  if (condition.kind === ExprKind.Binary && condition.op === (isThen ? Operator.And : Operator.Or)) {
    return narrowRefined(narrowRefined(kinds, condition.left, isThen), condition.right, isThen);
  }

  const found = conditionRefinement(condition, isThen);
  if (found === undefined) return kinds;

  const [name, refined, suffix] = found;
  const held = variableKind(kinds, name);
  if (held === undefined || !isScalarKind(held) || !isSizedKind(held) || kinds.has(mutableKey(name))) return kinds;
  // A comparison takes both sides of one type, so the literal must carry the name's own suffix.
  if (suffix !== undefined && suffix !== suffixOf(held)) return kinds;

  // A name already refined keeps its refinement unless the new one is narrower. With && neither may imply the other, so the
  // first one stays: it is still a true refinement, just a looser one than both together.
  const current = kinds.get(refinedKey(name));
  if (isRefinedLet(current) && !impliesRefinement(refined, current.refined, suffixOf(held))) return kinds;

  return new Map(kinds).set(refinedKey(name), { refined });
}

/**
 * The name a condition refines, the refinement that holds for it in the branch, and the suffix of the literal it compares with
 * (undefined for an is test, which has no literal). Undefined when the condition refines no name.
 */
function conditionRefinement(condition: Expr, isThen: boolean): readonly [string, Refinement, string | undefined] | undefined {
  if (condition.kind === ExprKind.Is) {
    const { operand, type } = condition;
    if (!isThen || operand.kind !== ExprKind.Identifier || type.kind !== TypeKind.Sized || type.refinement === undefined) return undefined;

    return [operand.name, type.refinement, undefined];
  }
  if (condition.kind !== ExprKind.Binary) return undefined;

  const relation = RELATIONS.get(condition.op);
  const { left, right } = condition;
  if (relation === undefined) return undefined;

  // A name on the left compares with the literal on the right, and a literal on the left is the name on the right, flipped.
  const sides = left.kind === ExprKind.Identifier && right.kind === ExprKind.Literal
    ? { name: left.name, literal: right, holds: relation }
    : left.kind === ExprKind.Literal && right.kind === ExprKind.Identifier
      ? { name: right.name, literal: left, holds: FLIPPED.get(relation) }
      : undefined;
  if (sides === undefined || sides.holds === undefined) return undefined;

  const holds = isThen ? sides.holds : COMPLEMENT.get(sides.holds);
  return holds === undefined ? undefined : [sides.name, { relation: holds, value: sides.literal.value }, sides.literal.suffix];
}
