// Parses the array literals: [element, ...] and [value; length].
import { locate } from "../../diagnostics/locate.ts";
import { ExprKind, TypeKind, type Expr } from "../base/ast.ts";
import { TokenKind, type Token } from "../base/tokenize.ts";
import { describe, fail, parsed, type Context, type Step } from "../base/parse-base.ts";
import { parseList } from "./parse-call.ts";
import type { ExpressionParser } from "./match/parse-match.ts";

/** Parses "[ element, ... ]". The opening bracket is at pos. */
export function parseArray(ctx: Context, opener: Token, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  if (ctx.tokens[pos + 1]?.kind === TokenKind.CloseBracket) {
    return fail(
      ctx,
      `empty brackets starting at ${locate(ctx.source, opener.index)}, where an array needs at least one element inside "[]"`,
      "an array holds at least one element, and nothing is between the brackets.",
    );
  }

  return parseExpression(ctx, pos + 1).andThen((first) => {
    if (ctx.tokens[first.next]?.kind === TokenKind.Semicolon) return parseRepeat(ctx, first.node, first.next + 1);

    const elements = parseList(ctx, pos + 1, parseExpression);
    return elements.andThen((elementsValue): Step<Expr> => {
      const close = ctx.tokens[elementsValue.next];
      if (close?.kind !== TokenKind.CloseBracket) {
        return fail(ctx, `${describe(ctx.source, close)}, where "," or "]" is required after an array element`, "the array has no comma or closing bracket after this element.");
      }

      return parsed(
        { kind: ExprKind.Array, elements: elementsValue.node },
        elementsValue.next + 1,
      );
    });
  });
}

/** Parses the "length ]" of [value; length], at pos. */
function parseRepeat(ctx: Context, value: Expr, pos: number): Step<Expr> {
  const token = ctx.tokens[pos];
  const param = token?.kind === TokenKind.Identifier ? ctx.types.get(token.text) : undefined;
  const named = param?.kind === TypeKind.Param && param.bound === "USize" ? param.name : undefined;
  const count = token?.kind === TokenKind.Number && /^[0-9]+$/.test(token.text) ? BigInt(token.text) : 0n;
  if (named === undefined && count === 0n) {
    return fail(ctx, `${describe(ctx.source, token)}, where the length of a repeated array is required`, "the length of [value; length] is a number of at least 1 or a length parameter, such as [0; 3], so that it is part of the array's type.");
  }
  if (ctx.tokens[pos + 1]?.kind !== TokenKind.CloseBracket) {
    return fail(ctx, `${describe(ctx.source, ctx.tokens[pos + 1])}, where "]" is required after the length of a repeated array`, "the bracket opened for this array has no matching closing bracket.");
  }

  return parsed({ kind: ExprKind.Array, elements: [value], repeat: { count, param: named } }, pos + 2);
}
