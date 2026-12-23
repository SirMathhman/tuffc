// Parses the refinement that a let annotation may end with, such as != 0 in I32 != 0. Only a sized type takes one, and only a
// plain number literal may follow the comparison.
import { TokenKind, Operator, NUMBER_SUFFIXES } from "../base/tokenize.ts";
import { Relation, TypeKind, type TypeExpr } from "../base/ast.ts";
import { describe, fail, parsed, type Context, type Step } from "../base/parse-base.ts";

export const RELATIONS: ReadonlyMap<Operator, Relation> = new Map([
  [Operator.Equal, Relation.Equal],
  [Operator.NotEqual, Relation.NotEqual],
  [Operator.Less, Relation.Less],
  [Operator.LessEqual, Relation.LessEqual],
  [Operator.Greater, Relation.Greater],
  [Operator.GreaterEqual, Relation.GreaterEqual],
]);

/**
 * The type with the refinement after it at pos, if one is there. Otherwise the type, unchanged, at pos. expected names the token that
 * must follow the type in the message, such as "=" after a let's type. lenient is for an is test, where the comparison may be an
 * ordinary one with a bool or a name on its right, so a comparison that is not a refinement is left.
 */
export function parseRefinement(ctx: Context, pos: number, type: TypeExpr, expected: string, lenient = false): Step<TypeExpr> {
  const op = ctx.tokens[pos];
  const relation = op?.kind === TokenKind.Operator ? RELATIONS.get(op.op) : undefined;
  if (relation === undefined) return parsed(type, pos);
  // Only an integer type takes a refinement. A >= after another type is left alone, since it may be a > and a =.
  if (type.kind !== TypeKind.Sized) {
    if (lenient || relation === Relation.GreaterEqual) return parsed(type, pos);

    return fail(ctx, `${describe(ctx.source, op)}, where ${expected} is required after the type`, "only integer types take a refinement yet, such as I32 != 0, and this type is not one.");
  }

  // A minus before the number makes it negative, as in I32 > -5.
  const sign = ctx.tokens[pos + 1];
  const negative = sign?.kind === TokenKind.Operator && sign.op === Operator.Minus;
  const at = negative ? pos + 2 : pos + 1;
  const number = ctx.tokens[at];
  if (number?.kind !== TokenKind.Number && lenient) return parsed(type, pos);
  if (number?.kind !== TokenKind.Number) {
    return fail(ctx, `${describe(ctx.source, number)}, where a number is required after the comparison of the refinement`, "a refinement compares the type with a plain number literal, such as I32 != 0.");
  }
  if (NUMBER_SUFFIXES.some((suffix) => number.text.endsWith(suffix)) || !/^[0-9]+$/.test(number.text)) {
    return fail(ctx, `${describe(ctx.source, number)}, where a plain number without a suffix is required in the refinement`, "the refinement takes its number from the type, so the number is written without a suffix, such as 0.");
  }

  const value = negative ? -BigInt(number.text) : BigInt(number.text);
  return parsed({ ...type, refinement: { relation, value } }, at + 1);
}
