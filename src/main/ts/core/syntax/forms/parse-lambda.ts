// A closure, parsed where a value is expected: (x : T, ...) => body, the untyped (x, y) => body and x => body, and a call argument
// written with "_", such as _ + 1, which is a closure with one parameter for each "_".
import { locate } from "../../diagnostics/locate.ts";
import { TokenKind, type Token } from "../base/tokenize.ts";
import { ExprKind, type Expr, type LambdaExpr, type LambdaParam, type TypeExpr } from "../base/ast.ts";
import { RESERVED, describe, fail, parsed, voidResult, type Context, type Step } from "../base/parse-base.ts";
import { parseType } from "../types/parse-type.ts";

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in so the two modules do not import each other. */
type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

/** Whether the tokens at pos open a closure: "()", "(NAME :", "(NAME," or "(NAME) =>". */
export function opensLambda(ctx: Context, pos: number): boolean {
  const first = ctx.tokens[pos + 1];
  if (first?.kind === TokenKind.CloseParen) return ctx.tokens[pos + 2]?.kind === TokenKind.FatArrow || ctx.tokens[pos + 2]?.kind === TokenKind.Colon;
  if (first?.kind !== TokenKind.Identifier) return false;

  const second = ctx.tokens[pos + 2];
  if (second?.kind === TokenKind.Colon || second?.kind === TokenKind.Comma) return true;

  return second?.kind === TokenKind.CloseParen && ctx.tokens[pos + 3]?.kind === TokenKind.FatArrow;
}

/** Whether the tokens at pos open "NAME => body", a closure with one untyped parameter. */
export function opensNamedLambda(ctx: Context, pos: number): boolean {
  const token = ctx.tokens[pos];
  return token?.kind === TokenKind.Identifier && !RESERVED.has(token.text) && ctx.tokens[pos + 1]?.kind === TokenKind.FatArrow;
}

/** Parses "NAME => body" at pos. */
export function parseNamedLambda(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  const name = ctx.tokens[pos];
  if (name?.kind !== TokenKind.Identifier) return fail(ctx, `${describe(ctx.source, name)}, where a parameter name is required in a closure`, "a closure is its parameter, then =>, then the value of its body.");

  const body = parseClosureBody(ctx, pos + 2, parseExpression);
  if (!body.ok) return body;

  const lambda: LambdaExpr = { kind: ExprKind.Lambda, params: [{ name: name.text }], body: body.value.node };
  return parsed(lambda, body.value.next);
}

/** Parses "(NAME : TYPE, ...) [: TYPE] => body". The "(" is at pos. */
export function parseLambda(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  const params = parseParams(ctx, pos + 1, []);
  if (!params.ok) return params;

  let next = params.value.next;
  let result: TypeExpr | undefined;
  if (ctx.tokens[next]?.kind === TokenKind.Colon) {
    const written = voidResult(ctx, next + 1) ?? parseType(ctx, next + 1);
    if (!written.ok) return written;

    result = written.value.node;
    next = written.value.next;
  }

  const arrow = ctx.tokens[next];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return fail(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the parameters of a closure`, "a closure is its parameters, then =>, then the value of its body.");
  }

  const body = parseClosureBody(ctx, next + 1, parseExpression);
  if (!body.ok) return body;

  const lambda: LambdaExpr = { kind: ExprKind.Lambda, params: params.value.node, result, body: body.value.node };
  return parsed(lambda, body.value.next);
}

/** Parses the body of a closure at pos. As in a Void fn, a braced body may end in no expression: the closure then gives Void. */
function parseClosureBody(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  const braced = ctx.tokens[pos]?.kind === TokenKind.OpenBrace;
  return parseExpression(braced ? { ...ctx, voidBody: pos } : ctx, pos);
}

/** What may follow the "}" of a braced body that is the whole body of a closure. */
const BODY_FOLLOWERS: ReadonlySet<TokenKind> = new Set([TokenKind.CloseParen, TokenKind.Comma, TokenKind.CloseBracket, TokenKind.CloseBrace, TokenKind.Semicolon]);

/** The position of the "}" that ends the braced closure body opening at pos, or undefined when the "{" is not such a body. */
export function closureBodyEnd(ctx: Context, pos: number): number | undefined {
  if (ctx.tokens[pos - 1]?.kind !== TokenKind.FatArrow) return undefined;

  let depth = 0;
  for (let at = pos; at < ctx.tokens.length; at += 1) {
    const kind = ctx.tokens[at]?.kind;
    if (kind === TokenKind.OpenBrace) depth += 1;
    if (kind === TokenKind.CloseBrace) depth -= 1;
    if (depth > 0) continue;

    const follower = ctx.tokens[at + 1]?.kind;
    return follower === undefined || BODY_FOLLOWERS.has(follower) ? at : undefined;
  }

  return undefined;
}

/** Parses the parameters from pos, after the "(", through the ")". */
function parseParams(ctx: Context, pos: number, before: readonly LambdaParam[]): Step<readonly LambdaParam[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseParen) return parsed(before, pos + 1);

  const name: Token | undefined = ctx.tokens[pos];
  const after = ctx.tokens[pos + 1];
  const untyped = after?.kind === TokenKind.Comma || after?.kind === TokenKind.CloseParen;
  if (name?.kind !== TokenKind.Identifier || (after?.kind !== TokenKind.Colon && !untyped) || name.text === "_" || (untyped && RESERVED.has(name.text))) {
    return fail(ctx, `${describe(ctx.source, name)}, where a parameter name is required in a closure`, "each parameter of a closure is written NAME or NAME : TYPE, and this one is neither.");
  }
  if (before.some((param) => param.name === name.text)) {
    return fail(ctx, `the parameter "${name.text}" at ${locate(ctx.source, name.index)} is declared twice`, "a parameter name can be used once in a parameter list, and this one already is.");
  }

  if (untyped) return afterParam(ctx, pos + 1, [...before, { name: name.text }]);

  const type = parseType(ctx, pos + 2);
  if (!type.ok) return type;

  return afterParam(ctx, type.value.next, [...before, { name: name.text, type: type.value.node }]);
}

/** Reads what follows a parameter at pos: "," and the rest of the list, or the ")" that ends it. */
function afterParam(ctx: Context, pos: number, params: readonly LambdaParam[]): Step<readonly LambdaParam[]> {
  const next = ctx.tokens[pos];
  if (next?.kind === TokenKind.Comma) return parseParams(ctx, pos + 1, params);
  if (next?.kind === TokenKind.CloseParen) return parsed(params, pos + 1);

  return fail(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after a parameter`, "a closure's parameters are separated by commas and end at a closing parenthesis.");
}
