import { err } from "../../diagnostics/result.ts";
import { TokenKind } from "./tokenize.ts";
import { ExprKind, type Expr, type MatchArm } from "./ast.ts";
import { describe, malformed, parsed, type Context, type Step } from "./parse-base.ts";

/** Parses an operand, as parseOperand does in parse-expr.ts. Passed in so the two modules do not import each other. */
export type OperandParser = (ctx: Context, pos: number, suffixes?: boolean) => Step<Expr>;

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in for the same reason. */
export type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

/** The expression parsers a match uses. */
export interface MatchParsers {
  readonly operand: OperandParser;
  readonly expression: ExpressionParser;
}

/** The fix for a match whose value is not in parentheses. */
const MATCH_PAREN_FIX = `wrap the value in parentheses, such as match (x) { case true => 1; case _ => 2; }`;

/** Parses "match (value) { case pattern => value; ... }". The "match" is at pos. */
export function parseMatch(ctx: Context, pos: number, parsers: MatchParsers): Step<Expr> {
  if (ctx.tokens[pos + 1]?.kind !== TokenKind.OpenParen) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, ctx.tokens[pos + 1])}, where "(" is required after "match"`,
        "a match takes its value in parentheses, and the token after match is not an opening parenthesis.",
        MATCH_PAREN_FIX,
      ),
    );
  }

  const scrutinee = parsers.operand(ctx, pos + 1, false);
  if (!scrutinee.ok) return scrutinee;

  const open = ctx.tokens[scrutinee.value.next];
  if (open?.kind !== TokenKind.OpenBrace) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, open)}, where "{" is required after the value of "match"`,
        "the cases are a braced list, and the token after the match value is not an opening brace.",
        `write the cases in braces after the value, such as match (x) { case _ => 1; }`,
      ),
    );
  }

  const arms = parseArms(ctx, scrutinee.value.next + 1, parsers);
  if (!arms.ok) return arms;

  return parsed(
    { kind: ExprKind.Match, scrutinee: scrutinee.value.node, arms: arms.value.node },
    arms.value.next,
  );
}

/** Parses the cases from pos through the closing brace. Only the last case may be _. */
function parseArms(ctx: Context, pos: number, parsers: MatchParsers): Step<readonly MatchArm[]> {
  const arm = parseArm(ctx, pos, parsers);
  if (!arm.ok) return arm;

  const next = ctx.tokens[arm.value.next];
  if (next?.kind === TokenKind.CloseBrace) return parsed([arm.value.node], arm.value.next + 1);
  if (arm.value.node.pattern === undefined && next?.kind === TokenKind.Identifier && next.text === "case") {
    return err(
      malformed(
        ctx.source,
        `a case _ is followed by another case, but _ matches every value, so the cases after it could never run`,
        "_ matches every value, so a case after it would never be reached.",
        `move case _ to the end of the match, after the other cases`,
      ),
    );
  }

  const rest = parseArms(ctx, arm.value.next, parsers);
  if (!rest.ok) return rest;

  return parsed([arm.value.node, ...rest.value.node], rest.value.next);
}

/** Parses one case that starts at pos with the word "case". The pattern is a number or boolean literal, or _. */
function parseArm(ctx: Context, pos: number, parsers: MatchParsers): Step<MatchArm> {
  const caseWord = ctx.tokens[pos];
  if (caseWord?.kind !== TokenKind.Identifier || caseWord.text !== "case") {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, caseWord)}, where "case" is required`,
        "a match needs at least one case before its closing brace, and the next token does not start one.",
        `write at least one case, such as case true => 1; and end the match with "}"`,
      ),
    );
  }

  const first = ctx.tokens[pos + 1];
  if (first?.kind === TokenKind.Identifier && first.text === "_") {
    return parseCaseValue(ctx, pos + 2, undefined, parsers);
  }

  const pattern = parsers.operand(ctx, pos + 1, false);
  if (!pattern.ok) return pattern;

  if (pattern.value.node.kind !== ExprKind.Literal && pattern.value.node.kind !== ExprKind.Boolean) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, first)}, where a case pattern is required`,
        "a case starts with a literal pattern or _, and the next token is neither.",
        `write a number or boolean literal such as 1, 2U8, or true, or _ to match any value.`,
      ),
    );
  }

  return parseCaseValue(ctx, pattern.value.next, pattern.value.node, parsers);
}

/** Parses "=> value ;" starting at pos, after a case pattern. The pattern is undefined for _. */
function parseCaseValue(ctx: Context, pos: number, pattern: Expr | undefined, parsers: MatchParsers): Step<MatchArm> {
  const arrow = ctx.tokens[pos];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, arrow)}, where "=>" is required after a case pattern`,
        "each case is a pattern followed by =>, and the arrow is missing after the pattern.",
        `write each case as case PATTERN => value;, such as case true => 1;`,
      ),
    );
  }

  const assigned = ctx.tokens[pos + 2];
  if (
    ctx.tokens[pos + 1]?.kind === TokenKind.Identifier &&
    (assigned?.kind === TokenKind.Equals || assigned?.kind === TokenKind.CompoundAssign)
  ) {
    return err(
      malformed(
        ctx.source,
        `a case value is an expression, but an assignment was written after "=>"`,
        "a case yields a value, and an assignment yields none.",
        `a case value is an expression, not an assignment; wrap the assignment in a block, such as { n += 1; 0 }`,
      ),
    );
  }

  const value = parsers.expression(ctx, pos + 1);
  if (!value.ok) return value;

  const semi = ctx.tokens[value.value.next];
  if (semi?.kind !== TokenKind.Semicolon) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, semi)}, where ";" is required after the value of a case`,
        "each case value must end at a semicolon so the next case can start, and it does not.",
        `end each case with ";", such as case true => 1;`,
      ),
    );
  }

  return parsed({ pattern, value: value.value.node }, value.value.next + 1);
}
