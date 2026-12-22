import { err } from "../../../diagnostics/result.ts";
import { TokenKind, type Token } from "../tokenize.ts";
import { PatternKind, type Pattern, type PatternPart } from "../ast.ts";
import { RESERVED, describe, malformed, parsed, type Context, type Step } from "../parse-expr.ts";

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
  if (!parts.ok) return parts;

  const names = parts.value.node.flatMap((part) => (part.name === undefined ? [] : [part.name]));
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  if (repeated !== undefined) {
    return problem(ctx, `the name "${repeated}" is bound by two parts of one pattern`, "each name a pattern binds is a new binding, so it can appear only once in the pattern.");
  }

  const fields = parts.value.node.flatMap((part) => (part.field === undefined ? [] : [part.field]));
  const taken = fields.find((field, i) => fields.indexOf(field) !== i);
  if (taken !== undefined) {
    return problem(ctx, `the field "${taken}" is taken twice in one pattern`, "a pattern takes each field once, so a second part for the same field says nothing new.");
  }

  return parsed({ kind: isArray ? PatternKind.Array : PatternKind.Struct, parts: parts.value.node }, parts.value.next);
}

/** Parses the parts from pos through the closing bracket or brace. before holds the parts already parsed. */
function parseParts(ctx: Context, pos: number, isArray: boolean, mutable: boolean, before: readonly PatternPart[]): Step<readonly PatternPart[]> {
  const closer = isArray ? TokenKind.CloseBracket : TokenKind.CloseBrace;
  if (before.length === 0 && ctx.tokens[pos]?.kind === closer) {
    return problem(ctx, "the pattern has no parts", "a pattern takes the parts of a value, and an empty pattern takes none.");
  }

  const part = parsePart(ctx, pos, isArray, mutable);
  if (!part.ok) return part;

  const parts = [...before, part.value.node];
  const next = ctx.tokens[part.value.next];
  if (next?.kind === TokenKind.Comma) return parseParts(ctx, part.value.next + 1, isArray, mutable, parts);
  if (next?.kind === closer) return parsed(parts, part.value.next + 1);

  return problem(ctx, `${describe(ctx.source, next)}, where "," or "${isArray ? "]" : "}"}" is required after a part of a pattern`, "the parts of a pattern are separated by commas and closed by a bracket or a brace.");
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
