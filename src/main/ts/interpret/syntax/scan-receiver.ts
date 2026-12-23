// The tokens of a written receiver: NAME.this or this alone, after an optional & or &mut.
import { TokenKind, type IdentifierToken } from "./tokenize.ts";
import type { Context } from "./parse-base.ts";

/** What follows the reference mode of a receiver: the struct name when it is written, and the token after "this". */
export interface ReceiverForm {
  readonly name?: IdentifierToken;
  readonly next: number;
}

/** The reference mode of a receiver, the token after it, and its form when the tokens there are a receiver. */
export interface ReceiverScan {
  readonly reference: boolean;
  readonly writable: boolean;
  readonly at: number;
  readonly form?: ReceiverForm;
}

function isWord(ctx: Context, pos: number, word: string): boolean {
  const token = ctx.tokens[pos];
  return token?.kind === TokenKind.Identifier && token.text === word;
}

/** Reads the tokens at pos as a receiver. It reports nothing: the caller decides what else the tokens may be. */
export function scanReceiver(ctx: Context, pos: number): ReceiverScan {
  const reference = ctx.tokens[pos]?.kind === TokenKind.Ampersand;
  const writable = reference && isWord(ctx, pos + 1, "mut");
  const at = reference ? pos + (writable ? 2 : 1) : pos;
  const mode = { reference, writable, at };
  const first = ctx.tokens[at];
  const dotted = ctx.tokens[at + 1]?.kind === TokenKind.Dot;
  if (isWord(ctx, at, "this") && !dotted) return { ...mode, form: { next: at + 1 } };
  if (first?.kind !== TokenKind.Identifier || !dotted || !isWord(ctx, at + 2, "this")) return mode;

  return { ...mode, form: { name: first, next: at + 3 } };
}
