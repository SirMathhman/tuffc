import { err } from "../../../diagnostics/result.ts";
import { TokenKind } from "../tokenize.ts";
import { StatementKind, type FnParam, type Statement } from "../ast.ts";
import { parseType } from "../types/parse-type.ts";
import { RESERVED, describe, malformed, parseExpression, parsed, type Context, type Step } from "../parse-expr.ts";
import { expectSemicolon } from "./parse-assign.ts";

/** The fix for a function declaration that is not written in full. */
const FN_FIX = `write a function as fn name(x: I32) : I32 => x;`;

function problem<T>(ctx: Context, cause: string): Step<T> {
  return err(malformed(ctx.source, cause, FN_FIX));
}

/** Parses "fn NAME ( [NAME : TYPE, ...] ) : TYPE => expression ;". The "fn" is at pos. */
export function parseFn(ctx: Context, pos: number): Step<Statement> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "fn"`);
  }
  if (ctx.tokens[pos + 2]?.kind !== TokenKind.OpenParen) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[pos + 2])}, where "(" is required after the name of a function`);
  }

  const params = parseParams(ctx, pos + 3);
  if (!params.ok) return params;

  const colon = ctx.tokens[params.value.next];
  if (colon?.kind !== TokenKind.Colon) {
    return problem(ctx, `${describe(ctx.source, colon)}, where ":" and the return type are required after the parameters`);
  }

  const returnType = parseType(ctx, params.value.next + 1);
  if (!returnType.ok) return returnType;

  const arrow = ctx.tokens[returnType.value.next];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the return type`);
  }

  const body = parseExpression(ctx, returnType.value.next + 1);
  if (!body.ok) return body;

  const semi = expectSemicolon(ctx, body.value.next);
  if (!semi.ok) return semi;

  return parsed(
    {
      kind: StatementKind.Fn,
      name: name.text,
      params: params.value.node,
      returnType: returnType.value.node,
      body: body.value.node,
    },
    semi.value,
  );
}

/** Parses the parameters after "(", through the ")". There may be none. */
function parseParams(ctx: Context, pos: number): Step<readonly FnParam[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseParen) return parsed([], pos + 1);

  return parseParamsFrom(ctx, pos, []);
}

/** Parses one "NAME : TYPE" at pos, then the rest. before holds the parameters already parsed. */
function parseParamsFrom(ctx: Context, pos: number, before: readonly FnParam[]): Step<readonly FnParam[]> {
  const name = ctx.tokens[pos];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a parameter name is required`);
  }
  if (before.some((param) => param.name === name.text)) {
    return problem(ctx, `the parameter "${name.text}" at index ${name.index} is declared twice`);
  }

  const colon = ctx.tokens[pos + 1];
  if (colon?.kind !== TokenKind.Colon) {
    return problem(ctx, `${describe(ctx.source, colon)}, where ":" and a type are required after a parameter name`);
  }

  const type = parseType(ctx, pos + 2);
  if (!type.ok) return type;

  const params = [...before, { name: name.text, type: type.value.node }];
  const next = ctx.tokens[type.value.next];
  if (next?.kind === TokenKind.Comma) return parseParamsFrom(ctx, type.value.next + 1, params);
  if (next?.kind === TokenKind.CloseParen) return parsed(params, type.value.next + 1);

  return problem(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after a parameter`);
}
