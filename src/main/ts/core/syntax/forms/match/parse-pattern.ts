import { err } from "../../../diagnostics/result.ts";
import { TokenKind, type Token } from "../../base/tokenize.ts";
import { ExprKind, PatternKind, StatementKind, TypeKind, type Expr, type Pattern, type PatternPart, type Statement } from "../../base/ast.ts";
import { parseType } from "../../types/parsing/parse-type.ts";
import { RESERVED, describe, isNameToken, malformed, parsed, type Context, type Step } from "../../base/parse-base.ts";

/** The fix for a pattern that is not written in full. */
const PATTERN_FIX = `write a pattern as let [a, _, c] = array; or let { x, y: z } = value;, with one name for each part.`;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, PATTERN_FIX));
}

/** Whether the token is the word mut, which makes the name after it mutable. */
function isMut(token: Token | undefined): boolean {
  return token?.kind === TokenKind.Identifier && token.text === "mut";
}

/** The text of a token that a pattern can bind or take a field from: a plain name, or _ for a part that is skipped. */
function nameText(token: Token | undefined): string | undefined {
  return token?.kind === TokenKind.Identifier && (token.text === "_" || !RESERVED.has(token.text)) ? token.text : undefined;
}

/**
 * Parses "[part, ...]" or "{field, ...}" at pos, where the bracket or brace is. A prefix mut makes
 * every name in the pattern mutable. Each name is bound once, and each field is taken once.
 */
export function parsePattern(ctx: Context, pos: number, mutable: boolean): Step<Pattern> {
  const isArray = ctx.tokens[pos]?.kind === TokenKind.OpenBracket;
  const parts = parseParts(ctx, pos + 1, isArray, mutable, []);
  return parts.andThen((partsValue) => {
    const names = partsValue.node.flatMap((part) => (part.name === undefined ? [] : [part.name]));
    const repeated = names.find((name, i) => names.indexOf(name) !== i);
    if (repeated !== undefined) {
      return problem(ctx, `the name "${repeated}" is bound by two parts of one pattern`, "each name a pattern binds is a new binding, so it can appear only once in the pattern.");
    }

    const fields = partsValue.node.flatMap((part) => (part.field === undefined ? [] : [part.field]));
    const taken = fields.find((field, i) => fields.indexOf(field) !== i);
    if (taken !== undefined) {
      return problem(ctx, `the field "${taken}" is taken twice in one pattern`, "a pattern takes each field once, so a second part for the same field says nothing new.");
    }

    return parsed({ kind: isArray ? PatternKind.Array : PatternKind.Struct, parts: partsValue.node }, partsValue.next);
  });
}

/**
 * Parses a pattern at pos, which may start with a prefix &. The & borrows the parts: each name is bound to
 * an immutable reference to its part, so the named value is not moved. A borrowing pattern takes no mut.
 */
export function parseAnyPattern(ctx: Context, pos: number, mutable: boolean): Step<Pattern> {
  if (ctx.tokens[pos]?.kind !== TokenKind.Ampersand) return parsePattern(ctx, pos, mutable);

  // &mut { ... } is a writable borrow, which only a module takes: its braces hold the fields and methods it writes through.
  const writable = isMut(ctx.tokens[pos + 1]);
  const start = writable ? pos + 2 : pos + 1;
  const open = ctx.tokens[start];
  if (writable && open?.kind !== TokenKind.OpenBrace) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, open)}, where "{" is required after "&mut" in a pattern`,
        "a writable borrowing pattern takes the fields of a module in braces, and the token after &mut is not a brace.",
        "write the pattern as let &mut { x, y } = Module;, with the braces after &mut.",
      ),
    );
  }
  if (open?.kind !== TokenKind.OpenBracket && open?.kind !== TokenKind.OpenBrace) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, open)}, where "[" or "{" is required after "&" in a pattern`,
        "a borrowing pattern is & followed by a pattern, and the token after & is not a bracket or brace.",
        "write the borrowing pattern as &[a, b] or &{ x, y }, with the & before the bracket or brace.",
      ),
    );
  }
  if (mutable) {
    return err(
      malformed(
        ctx.source,
        `"mut" is written before "&" in a pattern`,
        "a borrowing pattern binds immutable references, so it cannot take mut.",
        "remove mut, and write the names of a borrowing pattern without it, such as let &[a, b] = arr;.",
      ),
    );
  }

  return parsePattern(ctx, start, false).andThen((pattern) => {
    if (pattern.node.parts.some((part) => part.mutable)) {
      return err(
        malformed(
          ctx.source,
          `a part of a borrowing pattern is written mut`,
          "a borrowing pattern binds immutable references, so no part of it can be mut.",
          "remove mut from the parts of the borrowing pattern, or take the parts without & to bind mutable names.",
        ),
      );
    }

    return parsed({ ...pattern.node, borrowed: true, ...(writable ? { writable: true } : {}) }, pattern.next);
  });
}

/**
 * Parses a pattern that names its struct, such as Some<I32> { field } or None<I32> {}, at pos. Undefined
 * when the tokens at pos are not a struct type followed by an opening brace.
 */
export function namedPattern(ctx: Context, pos: number): Step<Pattern> | undefined {
  return parseType(ctx, pos).match<Step<Pattern> | undefined>(
    (typed) => {
      const type = typed.node;
      if (type.kind !== TypeKind.Struct || ctx.tokens[typed.next]?.kind !== TokenKind.OpenBrace) return undefined;

      return parseAnyPattern(ctx, typed.next, false).andThen((pattern) => parsed({ ...pattern.node, named: type }, pattern.next));
    },
    () => undefined,
  );
}

/**
 * Parses a case that names a generic struct with no fields and takes no braces, such as None<I32> before "=>". Undefined when
 * the tokens at pos are not one.
 */
export function unitPattern(ctx: Context, pos: number): Step<Pattern> | undefined {
  return parseType(ctx, pos).match<Step<Pattern> | undefined>(
    (typed) => {
      const type = typed.node;
      if (type.kind !== TypeKind.Struct || type.template === undefined || type.fields.length > 0 || ctx.tokens[typed.next]?.kind !== TokenKind.FatArrow) return undefined;

      return parsed({ kind: PatternKind.Struct, parts: [], named: type }, typed.next);
    },
    () => undefined,
  );
}

/** Parses the parts from pos through the closing bracket or brace. before holds the parts already parsed. */
function parseParts(ctx: Context, pos: number, isArray: boolean, mutable: boolean, before: readonly PatternPart[]): Step<readonly PatternPart[]> {
  const closer = isArray ? TokenKind.CloseBracket : TokenKind.CloseBrace;
  if (before.length === 0 && ctx.tokens[pos]?.kind === closer) {
    if (!isArray) return parsed([], pos + 1);

    return problem(ctx, "the pattern has no parts", "a pattern takes the parts of a value, and an empty array pattern takes none.");
  }

  return parsePart(ctx, pos, isArray, mutable).andThen((part) => {
    const parts = [...before, part.node];
    const next = ctx.tokens[part.next];
    if (next?.kind === TokenKind.Comma) return parseParts(ctx, part.next + 1, isArray, mutable, parts);
    if (next?.kind === closer) return parsed(parts, part.next + 1);

    return problem(ctx, `${describe(ctx.source, next)}, where "," or "${isArray ? "]" : "}"}" is required after a part of a pattern`, "the parts of a pattern are separated by commas and closed by a bracket or a brace.");
  });
}

/**
 * Parses one part: "[mut] NAME" in brackets, or "[mut] FIELD [: [mut] NAME]" in braces, where NAME
 * may be _. A part is a name, never another pattern, so a pattern is one level deep.
 */
function parsePart(ctx: Context, pos: number, isArray: boolean, mutable: boolean): Step<PatternPart> {
  const open = ctx.tokens[pos];
  if (open?.kind === TokenKind.OpenBracket || open?.kind === TokenKind.OpenBrace) {
    return problem(ctx, `${describe(ctx.source, open)}, where a name is required in a pattern`, "a pattern takes one level of parts, so each part is a name or _, and a nested pattern is not allowed.");
  }

  const prefixed = isMut(open) ? pos + 1 : pos;
  const word = nameText(ctx.tokens[prefixed]);
  const partMutable = mutable || prefixed !== pos;
  if (word === undefined) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[prefixed])}, where a name is required in a pattern`, "each part of a pattern is a plain name, or _ for a part that is skipped.");
  }

  if (isArray) return parsed({ name: word === "_" ? undefined : word, mutable: partMutable }, prefixed + 1);
  if (word === "_") {
    return problem(ctx, `"_" is written without a field, where a field name is required in braces`, "a struct pattern takes a field by its name, and _ only stands for a part that is skipped.");
  }

  const colon = ctx.tokens[prefixed + 1];
  if (colon?.kind !== TokenKind.Colon) return parsed({ name: word, mutable: partMutable, field: word }, prefixed + 1);

  const target = prefixed + 2;
  const renamed = isMut(ctx.tokens[target]) ? target + 1 : target;
  const name = nameText(ctx.tokens[renamed]);
  if (name === undefined) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[renamed])}, where a name is required after ":" in a pattern`, "a field can be renamed to a plain name, or to _ to skip it.");
  }

  return parsed({ name: name === "_" ? undefined : name, mutable: partMutable || renamed !== target, field: word }, renamed + 1);
}

/**
 * Whether the tokens at pos, after "is", start a pattern. Braces always do. Brackets do when they start
 * with a name or mut and no ";" comes before their "]"; otherwise they are an array type, such as [T; N].
 * A prefix & is a borrowing pattern when a pattern follows it, and a reference type otherwise.
 */
export function opensPattern(ctx: Context, pos: number): boolean {
  const open = ctx.tokens[pos];
  if (open?.kind === TokenKind.Ampersand) return opensPattern(ctx, pos + 1);
  if (open?.kind === TokenKind.OpenBrace) return true;
  if (isNameToken(open)) return namedPattern(ctx, pos) !== undefined;
  if (open?.kind !== TokenKind.OpenBracket) return false;

  const first = ctx.tokens[pos + 1];
  if (first?.kind !== TokenKind.Identifier || (first.text !== "mut" && RESERVED.has(first.text))) return false;

  let next = pos + 1;
  while (ctx.tokens[next] !== undefined) {
    const token = ctx.tokens[next];
    if (token?.kind === TokenKind.Semicolon) return false;
    if (token?.kind === TokenKind.CloseBracket) return true;

    next++;
  }

  return true;
}

/**
 * Parses the pattern after "is", at pos, on the operand before it. The operand must be a plain name,
 * because the then-branch of an if takes the parts of it again.
 */
export function parseIsPattern(ctx: Context, operand: Expr, pos: number): Step<Expr> {
  if (operand.kind !== ExprKind.Identifier || operand.alias === true) {
    return err(
      malformed(
        ctx.source,
        `the left side of "is" with a pattern is not a name, where a name is required`,
        "a pattern test takes the parts of a variable, and the then-branch of an if takes them again, so the value must be a name.",
        "bind the value to a name first, such as let v = value; and then write if (v is [a, b]).",
      ),
    );
  }

  const pattern = namedPattern(ctx, pos) ?? parseAnyPattern(ctx, pos, false);
  return pattern.andThen((patternValue) => parsed({ kind: ExprKind.IsPattern, operand, pattern: patternValue.node }, patternValue.next));
}

/**
 * The statements of a then-branch. A pattern test as the condition binds its names first, so the branch
 * takes the parts that the test matched. The let is lenient, because the test has already matched.
 */
export function withTestBinding(condition: Expr, statements: readonly Statement[]): readonly Statement[] {
  if (condition.kind !== ExprKind.IsPattern) return statements;

  return [{ kind: StatementKind.LetPattern, pattern: condition.pattern, value: condition.operand, lenient: true, test: true }, ...statements];
}

/** The value of a then-branch, as a block that binds a pattern test's names first. */
export function withTestValue(condition: Expr, value: Expr): Expr {
  if (condition.kind !== ExprKind.IsPattern) return value;

  return { kind: ExprKind.Block, statements: withTestBinding(condition, []), result: value };
}
