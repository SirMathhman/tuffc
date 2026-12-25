// A closure, parsed where a value is expected: (x : T, ...) => body, the untyped (x, y) => body and x => body, and a call argument
// written with "_", such as _ + 1, which is a closure with one parameter for each "_".
import { ok, err } from "../../diagnostics/result.ts";
import { locate } from "../../diagnostics/locate.ts";
import { TokenKind, type Token } from "../base/tokenize.ts";
import { ExprKind, type Expr, type LambdaExpr, type LambdaParam, type TypeExpr } from "../base/ast.ts";
import { moduleParam, RESERVED, closingBrace, describe, fail, parsed, voidResult, type Context, type Step } from "../base/parse-base.ts";
import { parseDeclaredType, parseType } from "../types/parsing/parse-type.ts";
import { whenResult } from "../../diagnostics/result-loops.ts";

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
  return body.andThen((bodyValue) => {
    const lambda: LambdaExpr = { kind: ExprKind.Lambda, params: [{ name: name.text }], body: bodyValue.node };
    return parsed(lambda, bodyValue.next);
  });
}

/** Parses "(NAME : TYPE, ...) [: TYPE] => body". The "(" is at pos. */
export function parseLambda(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  const params = parseParams(ctx, pos + 1, []);
  return params.andThen((paramsValue) => {
    let next = paramsValue.next;
    let result: TypeExpr | undefined;
    return whenResult(ctx.tokens[next]?.kind === TokenKind.Colon, () => {
      return (voidResult(ctx, next + 1) ?? parseType(ctx, next + 1)).andThen((written) => {
        result = written.node;
        next = written.next;
        return ok(undefined);
      });
    }).andThen(() => {
      const arrow = ctx.tokens[next];
      if (arrow?.kind !== TokenKind.FatArrow) {
        return fail(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the parameters of a closure`, "a closure is its parameters, then =>, then the value of its body.");
      }

      const body = parseClosureBody(ctx, next + 1, parseExpression);
      return body.andThen((bodyValue) => {
        const lambda: LambdaExpr = { kind: ExprKind.Lambda, params: paramsValue.node, result, body: bodyValue.node };
        return parsed(lambda, bodyValue.next);
      });
    });
  });
}

/** Parses the body of a closure at pos. As in a Void fn, a braced body may end in no expression: the closure then gives Void. */
function parseClosureBody(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  const close = closingBrace(ctx.tokens, pos);
  const body = parseExpression({ ...ctx, asyncName: undefined, ...(ctx.tokens[pos]?.kind === TokenKind.OpenBrace ? { voidBody: pos } : {}) }, pos);
  // The braces are the closure's own only when they hold the whole body, not when they start a longer one.
  body.ifPresent(({ next }) => {
    if (close === next - 1) ctx.closureBodies.add(pos);
  });

  return body;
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

  const taken = moduleParam(ctx, name.text, name.index);
  if (taken !== undefined) return err(taken);

  if (untyped) return afterParam(ctx, pos + 1, [...before, { name: name.text }]);

  const type = parseDeclaredType(ctx, pos + 2);
  return type.andThen((typeValue) => afterParam(ctx, typeValue.next, [...before, { name: name.text, type: typeValue.node }]));
}

/** Reads what follows a parameter at pos: "," and the rest of the list, or the ")" that ends it. */
function afterParam(ctx: Context, pos: number, params: readonly LambdaParam[]): Step<readonly LambdaParam[]> {
  const next = ctx.tokens[pos];
  if (next?.kind === TokenKind.Comma) return parseParams(ctx, pos + 1, params);
  if (next?.kind === TokenKind.CloseParen) return parsed(params, pos + 1);

  return fail(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after a parameter`, "a closure's parameters are separated by commas and end at a closing parenthesis.");
}
