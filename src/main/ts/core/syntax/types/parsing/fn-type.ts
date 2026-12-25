// Function types: a list of parameter types, then => and the result type, or the shorter T => R of one parameter.
import { FnMode } from "../../nodes/ast-kinds.ts";
import { TypeKind, type FnType, type TypeExpr } from "../../base/ast.ts";
import { TokenKind } from "../../base/tokenize.ts";
import { describe, fail, parsed, type Context, type Step, voidResult } from "../../base/parse-base.ts";

type TypeParser = (ctx: Context, pos: number) => Step<TypeExpr>;

export interface FnParts {
  readonly type: TypeParser;
  /** Parses a receiver written as a parameter type at pos, or gives undefined when there is none. */
  readonly receiver: (ctx: Context, pos: number) => Step<TypeExpr> | undefined;
}

/**
 * Parses a type where "=>" cannot start a body after it, as for a parameter, a let, or an alias. There T => R is the type of a
 * function used up by a call, with one parameter and no parentheses, as (T) => R is.
 */
export function declaredType(ctx: Context, pos: number, parseType: TypeParser): Step<TypeExpr> {
  const type = parseType(ctx, pos);
  return type.andThen(({ node, next }) => (ctx.tokens[next]?.kind !== TokenKind.FatArrow ? type : arrowResult(ctx, node, next + 1, parseType)));
}

/** Parses the result type of T => R from pos, after the "=>". */
function arrowResult(ctx: Context, param: TypeExpr, pos: number, parseType: TypeParser): Step<TypeExpr> {
  const result = voidResult(ctx, pos) ?? declaredType(ctx, pos, parseType);
  return result.andThen((resultValue) => {
    const fnType: FnType = { kind: TypeKind.Fn, mode: FnMode.FnOnce, params: [param], result: resultValue.node };
    return parsed(fnType, resultValue.next);
  });
}

/** Parses "(T => R)" from pos, after its "(". Undefined when the tokens are not that, but a list of parameter types. */
export function groupedArrow(ctx: Context, pos: number, parseType: TypeParser): Step<TypeExpr> | undefined {
  const param = ctx.tokens[pos]?.kind === TokenKind.CloseParen ? undefined : parseType(ctx, pos);
  return param?.match<Step<TypeExpr> | undefined>(
    ({ node, next }) => {
      if (ctx.tokens[next]?.kind !== TokenKind.FatArrow) return undefined;

      return arrowResult(ctx, node, next + 1, parseType).andThen((arrow) => {
        if (ctx.tokens[arrow.next]?.kind !== TokenKind.CloseParen) {
          return fail(ctx, `${describe(ctx.source, ctx.tokens[arrow.next])}, where ")" is required after a function type in parentheses`, "parentheses around T => R group it as one type, and they are not closed after its result.");
        }

        return parsed(arrow.node, arrow.next + 1);
      });
    },
    () => undefined,
  );
}

/** Parses the parameter types of a function type from pos, after its "(", then => and the result type. */
export function parseFnType(ctx: Context, pos: number, mode: FnMode, parts: FnParts): Step<TypeExpr> {
  const params = parseFnParams(ctx, pos, [], parts);
  return params.andThen((paramsValue) => {
    const arrow = ctx.tokens[paramsValue.next];
    if (arrow?.kind !== TokenKind.FatArrow) {
      return fail(ctx, `${describe(ctx.source, arrow)}, where "=>" is required in a function type`, "a function type is its parameter types, then => and the result type, such as (I32, I32) => I32.");
    }

    const result = voidResult(ctx, paramsValue.next + 1) ?? parts.type(ctx, paramsValue.next + 1);
    return result.andThen((resultValue) => {
      const fnType: FnType = { kind: TypeKind.Fn, mode, params: paramsValue.node, result: resultValue.node };
      return parsed(fnType, resultValue.next);
    });
  });
}

/** Parses the parameter types from pos through the ")" that closes them. */
function parseFnParams(ctx: Context, pos: number, before: readonly TypeExpr[], parts: FnParts): Step<readonly TypeExpr[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseParen) return parsed(before, pos + 1);

  return (parts.receiver(ctx, pos) ?? parts.type(ctx, pos)).andThen((param) => {
    const params = [...before, param.node];
    const next = ctx.tokens[param.next];
    if (next?.kind === TokenKind.Comma) return parseFnParams(ctx, param.next + 1, params, parts);
    if (next?.kind === TokenKind.CloseParen) return parsed(params, param.next + 1);

    return fail(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after a parameter type`, "the parameter types of a function type are separated by commas and end at a closing parenthesis.");
  });
}
