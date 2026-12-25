// The facts that a condition tells about two names, recorded for the arithmetic proofs in bounds.ts. An if whose condition compares a
// name with L + other or L - other, for a constant L, tells how the sum or the difference of the two names compares with L. The
// constant is in the range of its type, so a fact is never weaker than the bound it proves.
import { ExprKind, Relation, type BinaryExpr, type Expr } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { RELATIONS } from "../../../syntax/types/parsing/parse-refinement.ts";
import { mutableKey, refinedKey } from "../signature/name-keys.ts";
import { isNameFacts, variableKind, type NameKinds, type NameFacts } from "../signature/signature.ts";
import { inRange, isScalarKind, isSizedKind, suffixOf, ValueKind, type Kind } from "../../types/base/kinds.ts";
import { constantOf, type Constant } from "./constant.ts";

/** The sized integer type that an operation of the two operands has, where one has it and the other has it too or is a plain number. */
export function operandKind(left: Kind | undefined, right: Kind | undefined): ValueKind | undefined {
  const sized = [left, right].find((kind): kind is ValueKind => kind !== undefined && isScalarKind(kind) && isSizedKind(kind));

  return [left, right].every((kind) => kind === sized || kind === ValueKind.Number) ? sized : undefined;
}

/** The relation that holds where the given one does not. */
const COMPLEMENT: ReadonlyMap<Relation, Relation> = new Map([
  [Relation.Less, Relation.GreaterEqual],
  [Relation.GreaterEqual, Relation.Less],
  [Relation.LessEqual, Relation.Greater],
  [Relation.Greater, Relation.LessEqual],
]);

/** The relation with its sides swapped. */
const FLIPPED: ReadonlyMap<Relation, Relation> = new Map([
  [Relation.Equal, Relation.Equal],
  [Relation.Less, Relation.Greater],
  [Relation.LessEqual, Relation.GreaterEqual],
  [Relation.Greater, Relation.Less],
  [Relation.GreaterEqual, Relation.LessEqual],
]);

/** A comparison of a name with L + other or L - other, for a constant L. difference is set for L + other, which bounds name - other. */
interface Comparison {
  readonly name: string;
  readonly other: string;
  readonly relation: Relation;
  readonly difference: boolean;
  readonly constant: Constant;
}

/** The comparison that a condition writes, with the name on either side. */
function comparisonOf(condition: BinaryExpr): Comparison | undefined {
  const relation = RELATIONS.get(condition.op);
  if (relation === undefined) return undefined;

  const read = (name: Expr, bound: Expr, held: Relation | undefined): Comparison | undefined => {
    if (name.kind !== ExprKind.Identifier || held === undefined || bound.kind !== ExprKind.Binary) return undefined;

    const constant = constantOf(bound.left);
    if (constant === undefined || bound.right.kind !== ExprKind.Identifier) return undefined;
    if (bound.op !== Operator.Minus && bound.op !== Operator.Plus) return undefined;

    return { name: name.name, other: bound.right.name, relation: held, difference: bound.op === Operator.Plus, constant };
  };

  return read(condition.left, condition.right, relation) ?? read(condition.right, condition.left, FLIPPED.get(relation));
}

/**
 * The kinds in one branch of an if whose condition compares a name with L + other or L - other, with what it says about the two names
 * recorded. Only names of one sized integer type that are not mut take the fact, since nothing assigns them again. original holds the
 * names before any narrowing. The kinds are returned as they are when the condition gives no such fact.
 */
export function narrowSum(kinds: NameKinds, condition: Expr, isThen: boolean, original: NameKinds): NameKinds {
  if (condition.kind !== ExprKind.Binary) return kinds;

  const found = comparisonOf(condition);
  const relation = found === undefined ? undefined : isThen ? found.relation : COMPLEMENT.get(found.relation);
  if (found === undefined || relation === undefined) return kinds;

  const { name, other } = found;
  const type = operandKind(variableKind(kinds, name), variableKind(kinds, other));
  if (type === undefined || [name, other].some((each) => variableKind(kinds, each) !== type || original.has(mutableKey(each)))) return kinds;

  // A constant of plain numbers may leave the range of the type, where the comparison bounds nothing.
  const { suffix, value } = found.constant;
  if ((suffix !== "" && suffix !== suffixOf(type)) || !inRange(type, value)) return kinds;

  const atMost = relation === Relation.Less || relation === Relation.LessEqual || relation === Relation.Equal;
  const atLeast = relation === Relation.Greater || relation === Relation.GreaterEqual || relation === Relation.Equal;
  if (!atMost && !atLeast) return kinds;

  const current = kinds.get(refinedKey(name));
  const held: NameFacts = isNameFacts(current) ? current : { refined: [] };
  const sum = !found.difference;

  return new Map(kinds).set(refinedKey(name), {
    ...held,
    atMost: sum && atMost ? [...(held.atMost ?? []), other] : held.atMost,
    atLeast: sum && atLeast ? [...(held.atLeast ?? []), other] : held.atLeast,
    minusAtMost: !sum && atMost ? [...(held.minusAtMost ?? []), other] : held.minusAtMost,
    minusAtLeast: !sum && atLeast ? [...(held.minusAtLeast ?? []), other] : held.minusAtLeast,
  });
}
