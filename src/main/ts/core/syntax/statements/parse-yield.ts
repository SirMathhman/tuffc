// The yield statement, "yield EXPR;": it leaves the braced block that holds it with the value of EXPR.
import { parseExpression, parsed, type Context, type Step } from "../expressions/parse-expr.ts";
import { StatementKind, type YieldStatement } from "../base/ast.ts";
import { expectSemicolon } from "./shared/parse-assign.ts";

/** The fix for a yield whose value is not followed by a semicolon. */
const SEMICOLON_FIX = `put ";" after the value of yield, such as yield 100;`;

/** Parses "yield EXPR ;" at pos, where pos is the word yield. */
export function parseYield(ctx: Context, pos: number): Step<YieldStatement> {
  const value = parseExpression(ctx, pos + 1);
  if (!value.ok) return value;

  const semi = expectSemicolon(ctx, value.value.next, SEMICOLON_FIX);
  if (!semi.ok) return semi;

  return parsed({ kind: StatementKind.Yield, value: value.value.node }, semi.value);
}
