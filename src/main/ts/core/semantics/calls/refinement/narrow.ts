// Narrows a plain integer name by the condition of an if. In the then-branch the condition holds, so a comparison of the name with
// a constant, or an is test with a refinement, refines the name; in the else-branch its complement does. Only a name that is not
// mut takes a refinement, since nothing assigns it again.
import { ExprKind, Relation, TypeKind, type BinaryExpr, type Expr, type Refinement } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { RELATIONS } from "../../../syntax/types/parsing/parse-refinement.ts";
import { mutableKey, refinedKey } from "../signature/name-keys.ts";
import { isNameFacts, variableKind, type NameKinds } from "../signature/signature.ts";
import { isScalarKind, isSizedKind, suffixOf } from "../../types/base/kinds.ts";
import { lengthFrom, narrowBelow, withMinLength } from "./lengths.ts";
import { narrowSum } from "./facts.ts";
import { constantOf } from "./constant.ts";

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

/**
 * The kinds inside one branch of an if, with each plain integer name that the condition refines given the refinement. original
 * holds the names as they were before any narrowing, which says whether a name is mut.
 */
export function narrowRefined(kinds: NameKinds, condition: Expr, isThen: boolean, original: NameKinds = kinds): NameKinds {
  if (condition.kind === ExprKind.Not) return narrowRefined(kinds, condition.operand, !isThen, original);
  // Both sides of && hold in the then-branch, and both fail in the else-branch of ||.
  if (condition.kind === ExprKind.Binary && condition.op === (isThen ? Operator.And : Operator.Or)) {
    return narrowRefined(narrowRefined(kinds, condition.left, isThen, original), condition.right, isThen, original);
  }

  const below = narrowBelow(kinds, condition, isThen, original);
  if (below !== kinds) return below;

  const sized = narrowLength(kinds, condition, isThen);
  if (sized !== kinds) return sized;

  const summed = narrowSum(kinds, condition, isThen, original);
  if (summed !== kinds) return summed;

  const found = conditionRefinement(condition, isThen);
  if (found === undefined) return kinds;

  const [name, refined, suffix] = found;
  const held = variableKind(kinds, name);
  if (held === undefined || !isScalarKind(held) || !isSizedKind(held) || original.has(mutableKey(name))) return kinds;
  // A comparison takes both sides of one type, so the constant must carry the name's own suffix.
  if (suffix !== undefined && suffix !== suffixOf(held)) return kinds;

  // Each refinement that holds is kept, so && holds both, and a later let may rely on any of them.
  const current = kinds.get(refinedKey(name));
  const known = isNameFacts(current) ? current.refined : [];
  return new Map(kinds).set(refinedKey(name), { ...(isNameFacts(current) ? current : {}), refined: [...known, refined] });
}

/** The kinds in one branch of an if whose condition compares NAME.length with a constant, on either side. */
function narrowLength(kinds: NameKinds, condition: Expr, isThen: boolean): NameKinds {
  if (condition.kind !== ExprKind.Binary) return kinds;

  const relation = RELATIONS.get(condition.op);
  const { left, right } = condition;
  const onRight = constantOf(right);
  const onLeft = constantOf(left);
  const sides = onRight !== undefined
    ? { field: left, constant: onRight, holds: relation }
    : onLeft !== undefined && relation !== undefined
      ? { field: right, constant: onLeft, holds: FLIPPED.get(relation) }
      : undefined;
  if (sides === undefined || sides.holds === undefined) return kinds;

  const { field, constant } = sides;
  if (field.kind !== ExprKind.Field || field.name !== "length" || field.target.kind !== ExprKind.Identifier || field.target.local === true) return kinds;

  const holds = isThen ? sides.holds : COMPLEMENT.get(sides.holds);
  const length = holds === undefined ? undefined : lengthFrom(holds, Number(constant.value));
  return length === undefined ? kinds : withMinLength(kinds, field.target.name, length);
}

/**
 * The name a condition refines, the refinement that holds for it in the branch, and the suffix of the constant it compares with
 * (for an is test, the suffix of its type). Undefined when the condition refines no name.
 */
function conditionRefinement(condition: Expr, isThen: boolean): readonly [string, Refinement, string | undefined] | undefined {
  if (condition.kind === ExprKind.Is) {
    const { operand, type } = condition;
    if (!isThen || operand.kind !== ExprKind.Identifier || type.kind !== TypeKind.Sized || type.refinement === undefined) return undefined;

    return [operand.name, type.refinement, type.suffix];
  }
  if (condition.kind !== ExprKind.Binary) return undefined;

  const relation = RELATIONS.get(condition.op);
  const { left, right } = condition;
  if (relation === undefined) return undefined;

  // A name on the left compares with the constant on the right, and a constant on the left is the name on the right, flipped.
  const onRight = constantOf(right);
  const onLeft = constantOf(left);
  const sides = left.kind === ExprKind.Identifier && onRight !== undefined
    ? { name: left.name, constant: onRight, holds: relation }
    : onLeft !== undefined && right.kind === ExprKind.Identifier
      ? { name: right.name, constant: onLeft, holds: FLIPPED.get(relation) }
      : undefined;
  if (sides === undefined || sides.holds === undefined) return undefined;

  const holds = isThen ? sides.holds : COMPLEMENT.get(sides.holds);
  return holds === undefined ? undefined : [sides.name, { relation: holds, value: sides.constant.value }, sides.constant.suffix];
}

/** The kinds that the right operand of && or || is checked with: the left operand holds for && and fails for ||. */
export function rightScope(kinds: NameKinds, expr: BinaryExpr): NameKinds {
  if (expr.op === Operator.And) return narrowRefined(kinds, expr.left, true, kinds);
  if (expr.op === Operator.Or) return narrowRefined(kinds, expr.left, false, kinds);

  return kinds;
}
