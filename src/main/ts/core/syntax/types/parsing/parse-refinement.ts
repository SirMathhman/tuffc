// Parses the refinement that a let annotation may end with, such as != 0 in I32 != 0. Only a sized type takes one, and only a
// constant may follow the comparison: plain numbers and the type's MAX and MIN, joined by + and -, such as U8 < U8::MAX - 1.
import { TokenKind, Operator, NUMBER_SUFFIXES } from "../../base/tokenize.ts";
import { Relation, TypeKind, type SizedType, type TypeExpr } from "../../base/ast.ts";
import { sizedBound } from "../../nodes/ast-kinds.ts";
import { describe, fail, malformed, parsed, type Context, type Parsed, type Step } from "../../base/parse-base.ts";
import { err } from "../../../diagnostics/result.ts";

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

  const first = parseTerm(ctx, pos + 1, type.suffix, lenient);
  if (first === undefined) return parsed(type, pos);

  return first.andThen((term) => sumFrom(ctx, type, relation, term, lenient));
}

/** Adds to the first term of a bound each term that + or - joins to it. */
function sumFrom(ctx: Context, type: SizedType, relation: Relation, first: Parsed<bigint>, lenient: boolean): Step<TypeExpr> {
  let value = first.node;
  let next = first.next;
  for (let sign = signAt(ctx, next); sign !== undefined; sign = signAt(ctx, next)) {
    const term = parseTerm(ctx, next + 1, type.suffix, lenient);
    // In an is test, a + or - before a name is left to the expression around the test.
    if (term === undefined) break;

    const failed = term.match((read) => {
      value += sign === Operator.Minus ? -read.node : read.node;
      next = read.next;
      return undefined;
    }, (error) => error);
    if (failed !== undefined) return err(failed);
  }

  const after = ctx.tokens[next];
  if (!lenient && after?.kind === TokenKind.Operator && (after.op === Operator.Times || after.op === Operator.Divide)) {
    return err(malformed(ctx.source, `${describe(ctx.source, after)}, where a bound joins its terms with + and - only`, "a refinement takes a constant that is a sum or difference.", `write the product or quotient as one number, or as ${type.suffix}::MAX or ${type.suffix}::MIN plus or minus a number.`));
  }

  return parsed({ ...type, refinement: { relation, value } }, next);
}

/** The + or - at pos that joins two terms of a bound, if one is there. */
function signAt(ctx: Context, pos: number): Operator | undefined {
  const token = ctx.tokens[pos];
  return token?.kind === TokenKind.Operator && (token.op === Operator.Plus || token.op === Operator.Minus) ? token.op : undefined;
}

/**
 * One term of a bound: a plain number, or a bound of the refined type such as U8::MAX, either one with a minus before it. When
 * lenient, anything else gives undefined, so that the comparison is read as an ordinary one.
 */
function parseTerm(ctx: Context, pos: number, suffix: string, lenient: boolean): Step<bigint> | undefined {
  // A minus before the term makes it negative, as in I32 > -5.
  const negative = signAt(ctx, pos) === Operator.Minus;
  const at = negative ? pos + 1 : pos;
  const token = ctx.tokens[at];
  const named = token?.kind === TokenKind.Path ? sizedBound(token.text) : undefined;
  if (named !== undefined) {
    if (named.suffix !== suffix) {
      return err(malformed(ctx.source, `${describe(ctx.source, token)}, where a bound of ${suffix} is required in the refinement of ${suffix}`, "a refinement compares the values of its type, and this bound belongs to another type.", `write ${suffix}::MAX or ${suffix}::MIN, or a plain number.`));
    }

    return parsed(negative ? -named.value : named.value, at + 1);
  }
  if (token?.kind !== TokenKind.Number) {
    if (lenient) return undefined;

    return fail(ctx, `${describe(ctx.source, token)}, where a number or a bound such as ${suffix}::MAX is required in the refinement`, `a refinement compares the type with a constant: plain numbers, ${suffix}::MAX and ${suffix}::MIN, joined by + and -.`);
  }
  if (NUMBER_SUFFIXES.some((written) => token.text.endsWith(written)) || !/^[0-9]+$/.test(token.text)) {
    return fail(ctx, `${describe(ctx.source, token)}, where a plain number without a suffix is required in the refinement`, "the refinement takes its number from the type, so the number is written without a suffix, such as 0.");
  }

  return parsed(negative ? -BigInt(token.text) : BigInt(token.text), at + 1);
}
