// A closure, parsed where a value is expected: (x : T, ...) => body, the untyped (x, y) => body and x => body, and a call argument
// written with "_", such as _ + 1, which is a closure with one parameter for each "_".
import { TokenKind, type Token } from "../tokenize.ts";
import { ExprKind, type Expr, type LambdaExpr, type LambdaParam, type TypeExpr } from "../ast.ts";
import { RESERVED, describe, fail, parsed, type Context, type Step } from "../parse-base.ts";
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

/** Whether the word at pos is read as part of a closure: "NAME =>", or a "_" that stands for a parameter of a call argument. */
export function opensNamedLambda(ctx: Context, pos: number): boolean {
  if (ctx.placeholders?.has(pos) === true) return true;

  const token = ctx.tokens[pos];
  return token?.kind === TokenKind.Identifier && !RESERVED.has(token.text) && ctx.tokens[pos + 1]?.kind === TokenKind.FatArrow;
}

/** Parses such a word at pos: the parameter that a "_" stands for, or "NAME => body", a closure with one untyped parameter. */
export function parseNamedLambda(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  const placeholder = ctx.placeholders?.get(pos);
  if (placeholder !== undefined) return parsed({ kind: ExprKind.Identifier, name: placeholder }, pos + 1);

  const name = ctx.tokens[pos];
  if (name?.kind !== TokenKind.Identifier) return fail(ctx, `${describe(ctx.source, name)}, where a parameter name is required in a closure`, "a closure is its parameter, then =>, then the value of its body.");

  const body = parseExpression(ctx, pos + 2);
  if (!body.ok) return body;

  const lambda: LambdaExpr = { kind: ExprKind.Lambda, params: [{ name: name.text }], body: body.value.node };
  return parsed(lambda, body.value.next);
}

/**
 * Parses one argument of a call at pos. An argument holding "_" is a closure with one parameter for each "_", in order, so
 * map(_ + 1) is map(x => x + 1). The "_" of an argument inside another argument belong to the outer one.
 */
export function parseCallArgument(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  const argument = parseExpression(ctx, pos);
  if (!argument.ok) return argument;

  const slots: number[] = [];
  for (let index = pos; index < argument.value.next; index += 1) {
    const token = ctx.tokens[index];
    if (token?.kind === TokenKind.Identifier && token.text === "_" && ctx.placeholders?.has(index) !== true) slots.push(index);
  }

  if (slots.length === 0) return argument;

  const names = new Map([...(ctx.placeholders ?? []), ...slots.map((index, order): [number, string] => [index, `_${order + 1}`])]);
  const body = parseExpression({ ...ctx, placeholders: names }, pos);
  if (!body.ok) return body;

  const lambda: LambdaExpr = { kind: ExprKind.Lambda, params: slots.map((_, order) => ({ name: `_${order + 1}` })), body: body.value.node };
  return parsed(lambda, body.value.next);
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
function parseParams(ctx: Context, pos: number, before: readonly LambdaParam[]): Step<readonly LambdaParam[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseParen) return parsed(before, pos + 1);

  const name: Token | undefined = ctx.tokens[pos];
  const after = ctx.tokens[pos + 1];
  const untyped = after?.kind === TokenKind.Comma || after?.kind === TokenKind.CloseParen;
  if (name?.kind !== TokenKind.Identifier || (after?.kind !== TokenKind.Colon && !untyped) || (untyped && RESERVED.has(name.text))) {
    return fail(ctx, `${describe(ctx.source, name)}, where a parameter name is required in a closure`, "each parameter of a closure is written NAME or NAME : TYPE, and this one is neither.");
  }
  if (before.some((param) => param.name === name.text)) {
    return fail(ctx, `the parameter "${name.text}" at index ${name.index} is declared twice`, "a parameter name can be used once in a parameter list, and this one already is.");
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
