import { TokenKind } from "../tokenize.ts";
import { ExprKind, type Expr } from "../ast.ts";
import { describe, fail, parsed, type Context, type Step } from "../parse-base.ts";
import { parseType } from "../types/parse-type.ts";
import { typeName } from "../types/type-name.ts";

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
  const receiver = startsReceiver(ctx, at) ? receiverRef(ctx, at, writable) : undefined;
  if (receiver !== undefined) return receiver;
  if (target?.kind !== TokenKind.Identifier || reserved.has(target.text)) {
    return fail(ctx, `${describe(ctx.source, target)}, where a name is required after "&"`, "a reference borrows a variable, and the token after & is not a name.");
  }

  const indexes = parseRefIndexes(ctx, at + 1, expression);
  if (!indexes.ok) return indexes;

  return parsed({ kind: ExprKind.Ref, name: target.text, indexes: indexes.value.node, writable }, indexes.value.next);
}

/** Whether a reference at this position may name a receiver: a type in brackets, or a name followed by a dot. */
function startsReceiver(ctx: Context, at: number): boolean {
  const target = ctx.tokens[at];
  return target?.kind === TokenKind.OpenBracket || (target?.kind === TokenKind.Identifier && ctx.tokens[at + 1]?.kind === TokenKind.Dot);
}

/**
 * Parses "T.this" after a "&" or "&mut" at pos, where T is any type, as the reference to the receiver of that type. Undefined when
 * the tokens are not a type followed by .this, so the caller reports them as it did before.
 */
function receiverRef(ctx: Context, at: number, writable: boolean): Step<Expr> | undefined {
  const typed = parseType(ctx, at);
  if (!typed.ok) return undefined;

  const dot = ctx.tokens[typed.value.next];
  const word = ctx.tokens[typed.value.next + 1];
  if (dot?.kind !== TokenKind.Dot || word?.kind !== TokenKind.Identifier || word.text !== "this") return undefined;

  // A type written as one name, such as an alias or a struct, is named as written, as its receiver is.
  const head = ctx.tokens[at];
  const named = head?.kind === TokenKind.Identifier && typed.value.next === at + 1 ? head.text : typeName(typed.value.node);
  return parsed({ kind: ExprKind.Ref, name: `${named}.this`, indexes: [], writable }, typed.value.next + 2);
}

/** Parses the [index] suffixes of a reference target, such as [0][1] in &a[0][1]. */
function parseRefIndexes(ctx: Context, pos: number, expression: ExpressionParser): Step<readonly Expr[]> {
  if (ctx.tokens[pos]?.kind !== TokenKind.OpenBracket) return parsed([], pos);

  const index = expression(ctx, pos + 1);
  if (!index.ok) return index;

  if (ctx.tokens[index.value.next]?.kind !== TokenKind.CloseBracket) {
    return fail(ctx, `${describe(ctx.source, ctx.tokens[index.value.next])}, where "]" is required to close the index`, "the index opened by \"[\" has no matching \"]\" after its expression.");
  }

  const rest = parseRefIndexes(ctx, index.value.next + 1, expression);
  if (!rest.ok) return rest;

  return parsed([index.value.node, ...rest.value.node], rest.value.next);
}
