import { TokenKind } from "../tokenize.ts";
import { ExprKind, type Expr } from "../ast.ts";
import { describe, fail, parsed, type Context, type Step } from "../parse-base.ts";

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
  if (target?.kind !== TokenKind.Identifier || reserved.has(target.text)) {
    return fail(ctx, `${describe(ctx.source, target)}, where a name is required after "&"`, "a reference borrows a variable, and the token after & is not a name.");
  }

  const indexes = parseRefIndexes(ctx, at + 1, expression);
  if (!indexes.ok) return indexes;

  return parsed({ kind: ExprKind.Ref, name: target.text, indexes: indexes.value.node, writable }, indexes.value.next);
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
