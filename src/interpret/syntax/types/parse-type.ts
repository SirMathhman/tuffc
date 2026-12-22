import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { NUMBER_SUFFIXES, Operator, TokenKind, type Token } from "../tokenize.ts";
import { TypeKind, type TypeExpr } from "../ast.ts";
import { describe, fail, malformed, parsed, type Context, type Step } from "../parse-base.ts";

/** The fix for a malformed array type: the length goes after the element type. */
const LENGTH_FIX = `write the length as a plain number after the element type, such as [I32; 2].`;

/**
 * Parses a type after "is": a sized integer such as U8, Bool, or [T; N] for an array of N
 * elements of type T, where N is a plain number. &T and &mut T are references to a T.
 */
export function parseType(ctx: Context, pos: number): Step<TypeExpr> {
  const token = ctx.tokens[pos];
  if (token?.kind === TokenKind.Ampersand) return parseRefType(ctx, pos + 1);
  // "&&" is one token, so &&T is read here as a reference to a reference.
  if (token?.kind === TokenKind.Operator && token.op === Operator.And) {
    const inner = parseRefType(ctx, pos + 1);

    return inner.ok ? parsed({ kind: TypeKind.Ref, referent: inner.value.node, writable: false }, inner.value.next) : inner;
  }
  if (token?.kind === TokenKind.Identifier && NUMBER_SUFFIXES.includes(token.text)) {
    return parsed({ kind: TypeKind.Sized, suffix: token.text }, pos + 1);
  }
  if (token?.kind === TokenKind.Identifier && token.text === "Bool") {
    return parsed({ kind: TypeKind.Bool }, pos + 1);
  }

  const struct = token?.kind === TokenKind.Identifier ? ctx.structs.get(token.text) : undefined;
  if (struct !== undefined) return parsed(struct, pos + 1);

  const alias = token?.kind === TokenKind.Identifier ? ctx.aliases.get(token.text) : undefined;
  if (alias !== undefined) return parsed(alias, pos + 1);
  if (token?.kind !== TokenKind.OpenBracket) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, token)}, where a type is required`,
        `write a sized type such as U8, Bool, an array type such as [U8; 2], a reference type such as &U8, or a struct declared earlier.`,
      ),
    );
  }

  const element = parseType(ctx, pos + 1);
  if (!element.ok) return element;

  const semicolon = ctx.tokens[element.value.next];
  if (semicolon?.kind !== TokenKind.Semicolon) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, semicolon)}, where ";" is required after the element type of an array type`,
        LENGTH_FIX,
      ),
    );
  }

  const length = ctx.tokens[element.value.next + 1];
  if (length?.kind !== TokenKind.Number || !/^[0-9]+$/.test(length.text)) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, length)}, where the length of an array type must be a plain number`,
        LENGTH_FIX,
      ),
    );
  }
  if (BigInt(length.text) === 0n) {
    return err(
      malformed(
        ctx.source,
        "the length of an array type is 0, but an array always has at least one element, so no array can match this type",
        `write a length of at least 1, such as [I32; 1].`,
      ),
    );
  }

  const close = ctx.tokens[element.value.next + 2];
  if (close?.kind !== TokenKind.CloseBracket) {
    return fail(ctx, `${describe(ctx.source, close)}, where "]" is required to close an array type`);
  }

  return parsed(
    { kind: TypeKind.Array, element: element.value.node, length: BigInt(length.text) },
    element.value.next + 3,
  );
}

/** Parses "[mut] T" after the "&" of a reference type. */
function parseRefType(ctx: Context, pos: number): Step<TypeExpr> {
  const word = ctx.tokens[pos];
  const writable = word?.kind === TokenKind.Identifier && word.text === "mut";
  const referent = parseType(ctx, writable ? pos + 1 : pos);
  if (!referent.ok) return referent;

  return parsed({ kind: TypeKind.Ref, referent: referent.value.node, writable }, referent.value.next);
}
