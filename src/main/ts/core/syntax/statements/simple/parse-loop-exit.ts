// The statements "break;" and "continue;": they leave the loop whose body holds them, or the run of it. The checker refuses one that no loop holds.
import { parsed, type Context, type Step } from "../../forms/parse-expr.ts";
import { TokenKind } from "../../base/tokenize.ts";
import { StatementKind, type BreakStatement, type ContinueStatement } from "../../base/ast.ts";
import { expectSemicolon } from "./parse-assign.ts";

/** Whether the token at pos is the word break or continue. */
export function opensLoopExit(ctx: Context, pos: number): boolean {
  const word = ctx.tokens[pos];
  return word?.kind === TokenKind.Identifier && (word.text === "break" || word.text === "continue");
}

/** Parses "break ;" or "continue ;" at pos, where pos is the word. */
export function parseLoopExit(ctx: Context, pos: number): Step<BreakStatement | ContinueStatement> {
  const word = ctx.tokens[pos];
  const kind = word?.kind === TokenKind.Identifier && word.text === "continue" ? StatementKind.Continue : StatementKind.Break;
  const fix = `put ";" right after ${kind}, which takes no value and no label, such as ${kind};`;
  return expectSemicolon(ctx, pos + 1, fix).andThen((semi) => parsed({ kind }, semi));
}
