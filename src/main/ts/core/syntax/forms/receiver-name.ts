// A receiver is a type followed by .this, such as Point.this, I32.this, [I32; 3].this, B<I32>.this, or N::P.this. Its name is the
// same wherever it is written, in a declaration, a reference, or an operand, so every form reads the name through this file.
import { TokenKind } from "../base/tokenize.ts";
import { ExprKind, type Expr, type TypeExpr } from "../base/ast.ts";
import { RESERVED, isNameToken, parsed, type Context, type Step } from "../base/parse-base.ts";
import { parseType } from "../types/parsing/parse-type.ts";
import { typeName } from "../types/type-name.ts";

/**
 * The name of a receiver whose type is value, written from the token at at and ending before next: the name as written when the
 * type is one name, such as Point or I32, and otherwise the type's own name. The name ends with .this.
 */
export function receiverNameOf(ctx: Context, at: number, value: TypeExpr, next: number): string {
  const head = ctx.tokens[at];
  const written = head?.kind === TokenKind.Identifier && next === at + 1 ? head.text : typeName(value);
  return `${written}.this`;
}

/**
 * Parses "T.this" at pos, where T is any type: the operand that names the receiver of that type. Undefined when the tokens at pos
 * are not a type followed by .this, so the caller reads them some other way, such as an array literal.
 */
export function typeReceiverOperand(ctx: Context, pos: number): Step<Expr> | undefined {
  // A name that no type in scope has starts no type. Parsing it would build an error only to drop it, for nearly every operand.
  const head = ctx.tokens[pos];
  if (isNameToken(head) && !RESERVED.has(head.text) && !ctx.types.has(head.text) && ctx.contracts?.has(head.text) !== true) return undefined;

  const typed = parseType(ctx, pos);
  if (!typed.ok) return undefined;

  const dot = ctx.tokens[typed.value.next];
  const word = ctx.tokens[typed.value.next + 1];
  if (dot?.kind !== TokenKind.Dot || word?.kind !== TokenKind.Identifier || word.text !== "this") return undefined;

  return parsed({ kind: ExprKind.Identifier, name: receiverNameOf(ctx, pos, typed.value.node, typed.value.next), alias: false }, typed.value.next + 2);
}

/**
 * Parses "NAME.this" at pos for a name that the parser has not declared as a type yet, such as the struct a fn is declaring in its
 * own body. Undefined when the tokens are not NAME.this, or when NAME is a reserved word.
 */
export function receiverOperand(ctx: Context, name: string, pos: number): Step<Expr> | undefined {
  const dot = ctx.tokens[pos + 1];
  const word = ctx.tokens[pos + 2];
  if (RESERVED.has(name) || dot?.kind !== TokenKind.Dot || word?.kind !== TokenKind.Identifier || word.text !== "this") return undefined;

  return parsed({ kind: ExprKind.Identifier, name: `${name}.this`, alias: false }, pos + 3);
}
