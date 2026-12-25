import { err } from "../../../diagnostics/result.ts";
import { Operator, TokenKind } from "../../base/tokenize.ts";
import { ExprKind, type Expr, type MatchArm, type Pattern } from "../../base/ast.ts";
import { describe, malformed, parsed, isAlias, isNameToken, RESERVED, type Context, type Step } from "../../base/parse-base.ts";
import { namedPattern, parseAnyPattern, unitPattern } from "./parse-pattern.ts";

/** The pattern or shape that starts a case, before the case's value. */
interface CaseHead {
  readonly pattern: Expr | undefined;
  readonly shape?: Pattern;
}

/** Parses an operand, as parseOperand does in parse-expr.ts. Passed in so the two modules do not import each other. */
export type OperandParser = (ctx: Context, pos: number, suffixes?: boolean) => Step<Expr>;

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in for the same reason. */
export type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

/** The expression parsers a match uses. */
export interface MatchParsers {
  readonly operand: OperandParser;
  readonly expression: ExpressionParser;
}

/** The expressions a case may compare the matched value with. */
const CASE_VALUES: ReadonlySet<ExprKind> = new Set([ExprKind.Literal, ExprKind.Boolean, ExprKind.Text]);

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
  return scrutinee.andThen((scrutineeValue) => {
    const open = ctx.tokens[scrutineeValue.next];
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

    const arms = parseArms(ctx, scrutineeValue.next + 1, parsers);
    return arms.andThen((armsValue) => {
      if (armsValue.node.some((arm) => arm.shape?.borrowed === true) && scrutineeValue.node.kind !== ExprKind.Identifier) {
        return err(
          malformed(
            ctx.source,
            "the value of match is not a name, but a case borrows its parts, where a name is required",
            "a borrowing case takes references to the parts of a name, and the value of match is not one.",
            "bind the value to a name first, such as let v = value; and then write match (v) { case &[a, b] => 1; }.",
          ),
        );
      }

      return parsed(
        { kind: ExprKind.Match, scrutinee: scrutineeValue.node, arms: armsValue.node },
        armsValue.next,
      );
    });
  });
}

/** Parses the cases from pos through the closing brace. Only the last case may be _. */
function parseArms(ctx: Context, pos: number, parsers: MatchParsers): Step<readonly MatchArm[]> {
  return parseArm(ctx, pos, parsers).andThen((arm) => {
    const next = ctx.tokens[arm.next];
    if (next?.kind === TokenKind.CloseBrace) return parsed([arm.node], arm.next + 1);
    if (isCatchAll(arm.node) && next?.kind === TokenKind.Identifier && next.text === "case") {
      return err(
        malformed(
          ctx.source,
          `a case _ is followed by another case, but _ matches every value, so the cases after it could never run`,
          "_ matches every value, so a case after it would never be reached.",
          `move case _ to the end of the match, after the other cases`,
        ),
      );
    }

    return parseArms(ctx, arm.next, parsers).andThen((rest) => parsed([arm.node, ...rest.node], rest.next));
  });
}

/** Whether a case matches every value: a case _, which has neither a literal pattern nor a shape. */
function isCatchAll(arm: MatchArm): boolean {
  return arm.pattern === undefined && arm.shape === undefined;
}

/**
 * Parses one case that starts at pos with the word "case". The pattern is a number, boolean, char, or
 * string literal, a variable name, an array or struct shape such as [a, b] or { x, y }, or _.
 */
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
    return parseCaseValue(ctx, pos + 2, { pattern: undefined }, parsers);
  }

  const opener = ctx.tokens[pos + 1];
  if (opener?.kind === TokenKind.OpenBracket || opener?.kind === TokenKind.OpenBrace || opener?.kind === TokenKind.Ampersand) {
    const shape = parseAnyPattern(ctx, pos + 1, false);
    return shape.andThen((shapeValue) => parseCaseValue(ctx, shapeValue.next, { pattern: undefined, shape: shapeValue.node }, parsers));
  }

  const named = namedPattern(ctx, pos + 1) ?? unitPattern(ctx, pos + 1);
  if (named !== undefined) {
    return named.andThen((namedValue) => parseCaseValue(ctx, namedValue.next, { pattern: undefined, shape: namedValue.node }, parsers));
  }

  const after = ctx.tokens[pos + 2];
  // A name before => would read as the parameter of a closure, so it is taken here as the variable the case compares with.
  if (first?.kind === TokenKind.Identifier && after?.kind === TokenKind.FatArrow && !RESERVED.has(first.text)) {
    return parseCaseValue(ctx, pos + 2, { pattern: { kind: ExprKind.Identifier, name: first.text, alias: isAlias(ctx, first.text) } }, parsers);
  }

  if (isNameToken(first) && (after?.kind === TokenKind.OpenBrace || (after?.kind === TokenKind.Operator && after.op === Operator.Less))) {
    return err(
      malformed(
        ctx.source,
        `${first.text} is not a struct, so a case cannot name it`,
        `a case that names a struct, such as case Some<I32> { field } => field;, needs a struct declared earlier, and ${first.text} is not one.`,
        `declare ${first.text} as a struct before the match, such as struct ${first.text}<T> { field : T }, or name a struct that is declared.`,
      ),
    );
  }

  const pattern = parsers.operand(ctx, pos + 1, false);
  return pattern.andThen((patternValue) => {
    if (!CASE_VALUES.has(patternValue.node.kind)) {
      return err(
        malformed(
          ctx.source,
          `${describe(ctx.source, first)}, where a case pattern is required`,
          "a case starts with a literal, a variable name, a shape, or _, and the next token starts none of these.",
          `write a literal such as 1, true, 'a', or "text", the name of a variable to compare with, or _ to match any value.`,
        ),
      );
    }

    return parseCaseValue(ctx, patternValue.next, { pattern: patternValue.node }, parsers);
  });
}

/** Parses "=> value ;" starting at pos, after a case pattern or shape. The head is that pattern or shape. */
function parseCaseValue(ctx: Context, pos: number, head: CaseHead, parsers: MatchParsers): Step<MatchArm> {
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
  return value.andThen((valueValue) => {
    const semi = ctx.tokens[valueValue.next];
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

    return parsed({ ...head, value: valueValue.node }, valueValue.next + 1);
  });
}
