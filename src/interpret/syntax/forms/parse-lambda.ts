// A closure written as (x : T, ...) => body, parsed where a value is expected.
import { TokenKind, type Token } from "../tokenize.ts";
import { ExprKind, type Expr, type FnParam, type LambdaExpr, type TypeExpr } from "../ast.ts";
import { describe, fail, parsed, type Context, type Step } from "../parse-base.ts";
import { parseType } from "../types/parse-type.ts";

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in so the two modules do not import each other. */
type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

/** Whether the tokens at pos open a closure: "()" or "(NAME :", followed by its "=>" or its parameters. */
export function opensLambda(ctx: Context, pos: number): boolean {
  const first = ctx.tokens[pos + 1];
  if (first?.kind === TokenKind.CloseParen) return ctx.tokens[pos + 2]?.kind === TokenKind.FatArrow || ctx.tokens[pos + 2]?.kind === TokenKind.Colon;

  return first?.kind === TokenKind.Identifier && ctx.tokens[pos + 2]?.kind === TokenKind.Colon;
}

/** Parses "(NAME : TYPE, ...) [: TYPE] => body". The "(" is at pos. */
export function parseLambda(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  const params = parseParams(ctx, pos + 1, []);
  if (!params.ok) return params;

  let next = params.value.next;
  let result: TypeExpr | undefined;
  if (ctx.tokens[next]?.kind === TokenKind.Colon) {
    const written = parseType(ctx, next + 1);
    if (!written.ok) return written;

    result = written.value.node;
    next = written.value.next;
  }

  const arrow = ctx.tokens[next];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return fail(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the parameters of a closure`, "a closure is its parameters, then =>, then the value of its body.");
  }

  const body = parseExpression(ctx, next + 1);
  if (!body.ok) return body;

  const lambda: LambdaExpr = { kind: ExprKind.Lambda, params: params.value.node, result, body: body.value.node };
  return parsed(lambda, body.value.next);
}

/** Parses the parameters from pos, after the "(", through the ")". */
function parseParams(ctx: Context, pos: number, before: readonly FnParam[]): Step<readonly FnParam[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseParen) return parsed(before, pos + 1);

  const name: Token | undefined = ctx.tokens[pos];
  if (name?.kind !== TokenKind.Identifier || ctx.tokens[pos + 1]?.kind !== TokenKind.Colon) {
    return fail(ctx, `${describe(ctx.source, name)}, where a parameter name is required in a closure`, "each parameter of a closure is written NAME : TYPE, and this one is not.");
  }
  if (before.some((param) => param.name === name.text)) {
    return fail(ctx, `the parameter "${name.text}" at index ${name.index} is declared twice`, "a parameter name can be used once in a parameter list, and this one already is.");
  }

  const type = parseType(ctx, pos + 2);
  if (!type.ok) return type;

  const params = [...before, { name: name.text, type: type.value.node }];
  const next = ctx.tokens[type.value.next];
  if (next?.kind === TokenKind.Comma) return parseParams(ctx, type.value.next + 1, params);
  if (next?.kind === TokenKind.CloseParen) return parsed(params, type.value.next + 1);

  return fail(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after a parameter`, "a closure's parameters are separated by commas and end at a closing parenthesis.");
}
