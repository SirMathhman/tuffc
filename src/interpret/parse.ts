import type { InterpretTuffError } from "../diagnostics/interpret-tuff-error.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import type { Token } from "./tokenize.ts";
import { blockNode, parseBody, parseBraced } from "./parse-block.ts";
import { malformed, type Context, type Expr } from "./parse-expr.ts";

export type { Expr, Statement } from "./parse-expr.ts";

/*
 * Grammar:
 *
 *   Program      = Body                      (must end in a final expression)
 *   Body         = Statement* Expression?    (Expression? absent only in a block)
 *   Statement    = Let | Assign | Expression ";" | BlockStatement
 *   BlockStatement = "{" Statement* "}"      (no final expression)
 *   Let          = "let" "mut"? NAME "=" Expression ";"
 *   Assign       = NAME "=" Expression ";"
 *   Expression   = Term (("+" | "-") Term)*  (left associative)
 *   Term         = Operand (("*" | "/") Operand)*
 *   Operand      = NUMBER | NAME | "(" Expression ")" | BlockExpression
 *   BlockExpression = "{" Statement* Expression "}"
 *
 * A block with a final expression is a block expression. It cannot start a
 * statement, and no expression statement may contain one.
 */

/**
 * Builds an expression tree from tokens. * and / bind tighter than + and -,
 * operators associate to the left, and parentheses group one expression.
 * The top level and braces hold statements followed by an optional final
 * expression. The top level must end in an expression. Every token must be
 * consumed.
 */
export function parse(
  source: string,
  tokens: Token[],
): Result<Expr, InterpretTuffError> {
  const ctx: Context = { source, tokens, parseBlock: parseBraced };
  const body = parseBody(ctx, undefined, 0, []);
  if (!body.ok) return err(body.error);
  const { statements, result } = body.value.node;
  if (result === undefined) {
    return err(
      malformed(
        source,
        `input ends at index ${source.length} after a statement, where a final expression is required`,
        `end the block or program with a final expression, such as { 1; 2 }`,
      ),
    );
  }
  return ok(blockNode(statements, result));
}
