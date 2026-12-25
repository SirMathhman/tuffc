import { TokenKind } from "../base/tokenize.ts";
import { ExprKind, type Expr, type SliceRange } from "../base/ast.ts";
import { describe, fail, parsed, type Context, type Step } from "../base/parse-base.ts";
import { parseType } from "../types/parsing/parse-type.ts";
import { receiverNameOf } from "./receiver-name.ts";

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in so the two modules do not import each other. */
type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

/** Parses "& [mut] NAME [index]...". The "&" is at pos. reserved holds the words that cannot be names. */
export function parseRef(
  ctx: Context,
  pos: number,
  reserved: ReadonlySet<string>,
  expression: ExpressionParser,
): Step<Expr> {
  const word = ctx.tokens[pos + 1];
  const writable = word?.kind === TokenKind.Identifier && word.text === "mut";
  const at = writable ? pos + 2 : pos + 1;
  const target = ctx.tokens[at];
  const receiver = receiverRef(ctx, at, writable);
  if (receiver !== undefined) return receiver;
  if (target?.kind === TokenKind.OpenParen) return parseGroupedRef(ctx, at, writable, reserved, expression);
  if (target?.kind !== TokenKind.Identifier || reserved.has(target.text)) {
    return fail(ctx, `${describe(ctx.source, target)}, where a name is required after "&"`, "a reference borrows a variable, and the token after & is not a name.");
  }

  const path = parseRefPath(ctx, at + 1, expression);
  if (!path.ok) return path;

  return parsed({ kind: ExprKind.Ref, name: target.text, ...path.value.node, writable }, path.value.next);
}

/** Parses "( NAME [index]... )" after a "&" or "&mut", with the "(" at pos, which refers to the same place without it. */
function parseGroupedRef(ctx: Context, pos: number, writable: boolean, reserved: ReadonlySet<string>, expression: ExpressionParser): Step<Expr> {
  const target = ctx.tokens[pos + 1];
  if (target?.kind !== TokenKind.Identifier || reserved.has(target.text)) {
    return fail(ctx, `${describe(ctx.source, target)}, where a name is required after "&("`, "a reference borrows a variable or one of its elements, and the token is not a name.");
  }

  const path = parseRefPath(ctx, pos + 2, expression);
  if (!path.ok) return path;
  if (ctx.tokens[path.value.next]?.kind !== TokenKind.CloseParen) {
    return fail(ctx, `${describe(ctx.source, ctx.tokens[path.value.next])}, where ")" is required to close "&("`, "parentheses after & hold a name with its indexes, and nothing else.");
  }

  return parsed({ kind: ExprKind.Ref, name: target.text, ...path.value.node, writable }, path.value.next + 1);
}

/**
 * Parses "T.this" after a "&" or "&mut" at pos, where T is any type, as the reference to the receiver of that type. Undefined when
 * the tokens are not a type followed by .this, so the caller reads the name as it did before.
 */
function receiverRef(ctx: Context, at: number, writable: boolean): Step<Expr> | undefined {
  const typed = parseType(ctx, at);
  if (!typed.ok) return undefined;

  const dot = ctx.tokens[typed.value.next];
  const word = ctx.tokens[typed.value.next + 1];
  if (dot?.kind !== TokenKind.Dot || word?.kind !== TokenKind.Identifier || word.text !== "this") return undefined;

  return parsed({ kind: ExprKind.Ref, name: receiverNameOf(ctx, at, typed.value.node, typed.value.next), indexes: [], writable }, typed.value.next + 2);
}

/** What follows the name of a reference target: its indexes, and the range that ends them, if any. */
interface RefPath {
  readonly indexes: readonly Expr[];
  readonly range?: SliceRange;
}

/** Parses the [index] suffixes of a reference target, such as [0][1] in &a[0][1], where the last may be a range such as [1..]. */
function parseRefPath(ctx: Context, pos: number, expression: ExpressionParser): Step<RefPath> {
  if (ctx.tokens[pos]?.kind !== TokenKind.OpenBracket) return parsed({ indexes: [] }, pos);

  const open = pos + 1;
  const first = ctx.tokens[open]?.kind === TokenKind.DotDot ? undefined : expression(ctx, open);
  if (first !== undefined && !first.ok) return first;

  const after = first === undefined ? open : first.value.next;
  if (ctx.tokens[after]?.kind === TokenKind.DotDot) return parseRange(ctx, first?.value.node, after + 1, expression);
  if (first === undefined || ctx.tokens[after]?.kind !== TokenKind.CloseBracket) return unclosed(ctx, after);

  const rest = parseRefPath(ctx, after + 1, expression);
  if (!rest.ok) return rest;

  return parsed({ ...rest.value.node, indexes: [first.value.node, ...rest.value.node.indexes] }, rest.value.next);
}

/** Parses the end of a range and the "]" after it, with pos just after "..". Nothing may be indexed after a range. */
function parseRange(ctx: Context, start: Expr | undefined, pos: number, expression: ExpressionParser): Step<RefPath> {
  const end = ctx.tokens[pos]?.kind === TokenKind.CloseBracket ? undefined : expression(ctx, pos);
  if (end !== undefined && !end.ok) return end;

  const close = end === undefined ? pos : end.value.next;
  if (ctx.tokens[close]?.kind !== TokenKind.CloseBracket) return unclosed(ctx, close);
  if (ctx.tokens[close + 1]?.kind === TokenKind.OpenBracket) {
    return fail(ctx, `${describe(ctx.source, ctx.tokens[close + 1])}, where a reference target ends at its range`, "a range is the last suffix of a reference target, since what it borrows is a slice.");
  }

  return parsed({ indexes: [], range: { start, end: end?.value.node } }, close + 1);
}

function unclosed(ctx: Context, pos: number): Step<RefPath> {
  return fail(ctx, `${describe(ctx.source, ctx.tokens[pos])}, where "]" is required to close the index`, "the index opened by \"[\" has no matching \"]\" after its expression.");
}
