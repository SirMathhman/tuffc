import { echoInput } from "../../../diagnostics/diagnostic.ts";
import { err } from "../../../diagnostics/result.ts";
import { locateToken, malformed } from "../../base/parse-base.ts";
// The return statement, "return EXPR;": it leaves the fn that holds it with the value of EXPR, from inside any blocks and operands.
import { parseExpression, parsed, type Context, type Step } from "../../forms/parse-expr.ts";
import { StatementKind, type ReturnStatement } from "../../base/ast.ts";
import { expectSemicolon } from "./parse-assign.ts";

/** The fix for a return whose value is not followed by a semicolon. */
const SEMICOLON_FIX = `put ";" after the value of return, such as return 100;`;

/** Parses "return EXPR ;" at pos, where pos is the word return. */
export function parseReturn(ctx: Context, pos: number): Step<ReturnStatement> {
  if (ctx.asyncName !== undefined) {
    return err(malformed(ctx.source, `"return" at ${locateToken(ctx, pos)} is written in the body of the async fn "${echoInput(ctx.asyncName)}"`, "the body of an async fn gives its result to a continuation, and may run as a closure after an await, which a return cannot leave.", "give the result as the final expression of the body, such as if (c) { 1U8 } else { 2U8 }"));
  }

  const value = parseExpression(ctx, pos + 1);
  if (!value.ok) return value;

  const semi = expectSemicolon(ctx, value.value.next, SEMICOLON_FIX);
  if (!semi.ok) return semi;

  return parsed({ kind: StatementKind.Return, value: value.value.node }, semi.value);
}
