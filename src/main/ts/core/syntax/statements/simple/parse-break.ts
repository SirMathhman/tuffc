// The break statement, "break;": it leaves the nearest loop whose body holds it. The checker refuses one that no loop holds.
import { parsed, type Context, type Step } from "../../forms/parse-expr.ts";
import { StatementKind, type BreakStatement } from "../../base/ast.ts";
import { expectSemicolon } from "./parse-assign.ts";

/** The fix for a break that is not followed by a semicolon. */
const SEMICOLON_FIX = `put ";" right after break, which takes no value and no label, such as break;`;

/** Parses "break ;" at pos, where pos is the word break. */
export function parseBreak(ctx: Context, pos: number): Step<BreakStatement> {
  return expectSemicolon(ctx, pos + 1, SEMICOLON_FIX).andThen((semi) => parsed({ kind: StatementKind.Break }, semi));
}
