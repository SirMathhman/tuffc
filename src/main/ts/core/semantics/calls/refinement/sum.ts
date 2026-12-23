// The static proof that an addition of sized integers stays within the range of their type, so MIN <= a + b and a + b <= MAX. What is
// known of the operands, which literals, refinements and initializers give, may prove each side. So may a condition such as
// a <= I32::MAX - b or a >= I32::MIN - b, which says the same without an addition that could overflow. Arithmetic is checked, so a
// condition that was evaluated is true of the numbers.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, type Result } from "../../../diagnostics/result.ts";
import { ExprKind, Relation, type BinaryExpr, type Expr } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { RELATIONS } from "../../../syntax/types/parse-refinement.ts";
import { mutableKey, refinedKey } from "../signature/name-keys.ts";
import { isRefinedLet, variableKind, type InferKind, type NameKinds, type Range, type RefinedLet } from "../signature/signature.ts";
import { RANGES, isScalarKind, isSizedKind, suffixOf, ValueKind, type Kind } from "../../types/base/kinds.ts";
import { isQuery } from "../../state/query.ts";
import { divisorKind } from "./divisor.ts";
import { rangeOf } from "./range.ts";

/** A side of the range that a condition may tell the sum of two names keeps, named as the field of RefinedLet that records it. */
enum Side {
  AtMost = "atMost",
  AtLeast = "atLeast",
}

/** Whether a condition has told that the two names keep one side of the range: a + b <= MAX for AtMost, a + b >= MIN for AtLeast, of their type. */
function related(left: Expr, right: Expr, side: Side, kinds: NameKinds): boolean {
  if (left.kind !== ExprKind.Identifier || right.kind !== ExprKind.Identifier) return false;

  const holds = (name: string, other: string): boolean => {
    const entry = kinds.get(refinedKey(name));

    return isRefinedLet(entry) && entry[side]?.includes(other) === true;
  };

  return holds(left.name, right.name) || holds(right.name, left.name);
}

/** The sized integer type that an addition of the two operands has, where one has it and the other has it too or is a plain number. */
function sumKind(left: Kind | undefined, right: Kind | undefined): ValueKind | undefined {
  const sized = [left, right].find((kind): kind is ValueKind => kind !== undefined && isScalarKind(kind) && isSizedKind(kind));

  return [left, right].every((kind) => kind === sized || kind === ValueKind.Number) ? sized : undefined;
}

/** The error for an addition not proven to stay within its type. A query of kinds gives no error, since the check has already decided. */
function sumProblem(source: string, expr: BinaryExpr, left: Kind | undefined, right: Kind | undefined, kinds: NameKinds): InterpretTuffError | undefined {
  const kind = sumKind(left, right);
  const bounds = kind === undefined ? undefined : RANGES.get(kind);
  if (isQuery() || expr.op !== Operator.Plus || kind === undefined || bounds === undefined) return undefined;

  const whole = { lo: bounds[0], hi: bounds[1] };
  const a = rangeOf(expr.left, kinds, whole);
  const b = rangeOf(expr.right, kinds, whole);
  const under = a.hi + b.hi <= whole.hi || related(expr.left, expr.right, Side.AtMost, kinds);
  const over = a.lo + b.lo >= whole.lo || related(expr.left, expr.right, Side.AtLeast, kinds);
  if (under && over) return undefined;

  const type = suffixOf(kind);
  const bound = under ? `${type}::MIN` : over ? `${type}::MAX` : `${type}::MIN and ${type}::MAX`;
  const guard = whole.lo === 0n ? `if (a <= ${type}::MAX - b) { a + b }` : `if (b >= 0${type} && a <= ${type}::MAX - b) { a + b }, or if (b <= 0${type} && a >= ${type}::MIN - b) { a + b }`;

  return interpretError(
    InterpretTuffReason.Overflow,
    FILES.check,
    echoInput(source),
    `an addition of ${type} values is not proven to stay within ${bound} before the run`,
    "an addition may leave the range of its type, so the checker must see that both operands keep the sum inside it.",
    `add inside a condition on names that are not mut, such as ${guard}.`,
  );
}

/** The kind of the right operand of a binary operator, after the proofs that / and + need. */
export function provenRightKind(source: string, expr: BinaryExpr, left: Kind | undefined, kinds: NameKinds, inferKind: InferKind): Result<Kind | undefined, InterpretTuffError> {
  const right = divisorKind(source, expr, kinds, inferKind);
  if (!right.ok) return right;

  const unproven = sumProblem(source, expr, left, right.value, kinds);
  return unproven === undefined ? right : err(unproven);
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

/** A comparison of a name with L - other, for a literal L. */
interface Comparison {
  readonly name: string;
  readonly other: string;
  readonly relation: Relation;
}

/** The comparison of a name with L - other that a condition writes, with the name on either side. */
function comparisonOf(condition: BinaryExpr): Comparison | undefined {
  const relation = RELATIONS.get(condition.op);
  if (relation === undefined) return undefined;

  const read = (name: Expr, difference: Expr, held: Relation | undefined): Comparison | undefined => {
    if (name.kind !== ExprKind.Identifier || held === undefined || difference.kind !== ExprKind.Binary || difference.op !== Operator.Minus) return undefined;
    if (difference.left.kind !== ExprKind.Literal || difference.right.kind !== ExprKind.Identifier) return undefined;

    return { name: name.name, other: difference.right.name, relation: held };
  };

  return read(condition.left, condition.right, relation) ?? read(condition.right, condition.left, FLIPPED.get(relation));
}

/**
 * The kinds in one branch of an if whose condition compares a name with L - other, with what it says about the sum of the two
 * names recorded. Only names of one sized integer type that are not mut take the fact, since nothing assigns them again. original holds the names
 * before any narrowing. The kinds are returned as they are when the condition gives no such fact.
 */
export function narrowSum(kinds: NameKinds, condition: Expr, isThen: boolean, original: NameKinds): NameKinds {
  if (condition.kind !== ExprKind.Binary) return kinds;

  const found = comparisonOf(condition);
  const relation = found === undefined ? undefined : isThen ? found.relation : COMPLEMENT.get(found.relation);
  if (found === undefined || relation === undefined) return kinds;

  const { name, other } = found;
  const type = sumKind(variableKind(kinds, name), variableKind(kinds, other));
  if (type === undefined || [name, other].some((each) => variableKind(kinds, each) !== type || original.has(mutableKey(each)))) return kinds;

  const current = kinds.get(refinedKey(name));
  const held: RefinedLet = isRefinedLet(current) ? current : { refined: [] };
  const atMost = relation === Relation.Less || relation === Relation.LessEqual || relation === Relation.Equal;
  const atLeast = relation === Relation.Greater || relation === Relation.GreaterEqual || relation === Relation.Equal;
  if (!atMost && !atLeast) return kinds;

  return new Map(kinds).set(refinedKey(name), {
    ...held,
    atMost: atMost ? [...(held.atMost ?? []), other] : held.atMost,
    atLeast: atLeast ? [...(held.atLeast ?? []), other] : held.atLeast,
  });
}
