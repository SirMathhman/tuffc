import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TokenKind, Operator, type Token } from "./tokenize.ts";
import { StatementKind, type Statement } from "./ast.ts";
import {
  RESERVED,
  type Context,
  countStars,
  describe,
  fail,
  malformed,
  parseExpression,
  parsed,
  type Step,
} from "./parse-expr.ts";

/** Consumes ";" at pos and returns the position after it. */
export function expectSemicolon(
  ctx: Context,
  pos: number,
  fix?: string,
): Result<number, InterpretTuffError> {
  const semi = ctx.tokens[pos];
  if (semi?.kind !== TokenKind.Semicolon) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, semi)}, where ";" is required after the statement`,
        fix,
      ),
    );
  }

  return ok(pos + 1);
}


/** Parses "* NAME = expression ;" or "** NAME = expression ;". The first "*" is at pos. */
export function parseAssignDeref(
  ctx: Context,
  pos: number,
  fix?: string,
): Step<Statement> {
  const levels = countStars(ctx, pos);
  const nameTok = ctx.tokens[pos + levels];
  if (nameTok?.kind !== TokenKind.Identifier || RESERVED.has(nameTok.text)) {
    return fail(
      ctx,
      `${describe(ctx.source, nameTok)}, where a name is required after "*"`,
    );
  }

  const value = parseExpression(ctx, pos + levels + 2);
  if (!value.ok) return value;

  const semi = expectSemicolon(ctx, value.value.next, fix);
  if (!semi.ok) return semi;

  return parsed(
    {
      kind: StatementKind.AssignDeref,
      name: nameTok.text,
      levels,
      value: value.value.node,
    },
    semi.value,
  );
}

/** Parses "NAME = expression ;". The name is at pos. */
export function parseAssign(
  ctx: Context,
  pos: number,
  fix?: string,
): Step<Statement> {
  const nameTok = ctx.tokens[pos];
  if (nameTok?.kind !== TokenKind.Identifier || RESERVED.has(nameTok.text)) {
    return fail(
      ctx,
      `${describe(ctx.source, nameTok)}, where a name is required before "="`,
    );
  }

  const value = parseExpression(ctx, pos + 2);
  if (!value.ok) return value;

  const semi = expectSemicolon(ctx, value.value.next, fix);
  if (!semi.ok) return semi;

  return parsed(
    { kind: StatementKind.Assign, name: nameTok.text, value: value.value.node },
    semi.value,
  );
}

