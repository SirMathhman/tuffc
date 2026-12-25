// Parses List<I32>(&x), which makes a contract object from a reference.
import { ExprKind, type Expr } from "../base/ast.ts";
import { TokenKind, Operator } from "../base/tokenize.ts";
import { describe, fail, parsed, type Context, type Step } from "../base/parse-base.ts";
import { parseContractRef } from "../types/parsing/parse-type.ts";
import type { ExpressionParser } from "./match/parse-match.ts";

/** The contract object written at pos, or undefined when the name there is not a contract that is called. */
export function contractObjectOperand(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> | undefined {
  return opensContractObject(ctx, pos) ? parseContractObject(ctx, pos, parseExpression) : undefined;
}

/** Whether the name at pos is a contract that is called, such as List<I32>( or Named(. */
function opensContractObject(ctx: Context, pos: number): boolean {
  const token = ctx.tokens[pos];
  const next = ctx.tokens[pos + 1];
  if (token?.kind !== TokenKind.Identifier || ctx.contracts?.has(token.text) !== true) return false;

  return next?.kind === TokenKind.OpenParen || (next?.kind === TokenKind.Operator && next.op === Operator.Less);
}

/** Parses "NAME [<T, ...>] ( value )", with the name at pos. */
function parseContractObject(ctx: Context, pos: number, parseExpression: ExpressionParser): Step<Expr> {
  const contract = parseContractRef(ctx, pos);
  return contract.andThen((contractValue) => {
    const open = contractValue.next;
    if (ctx.tokens[open]?.kind !== TokenKind.OpenParen) {
      return fail(ctx, `${describe(ctx.source, ctx.tokens[open])}, where "(" is required after the contract`, "a contract is called with the reference that its object holds, such as List<I32>(&mut x).");
    }

    const value = parseExpression(ctx, open + 1);
    return value.andThen((valueValue) => {
      if (ctx.tokens[valueValue.next]?.kind !== TokenKind.CloseParen) {
        return fail(ctx, `${describe(ctx.source, ctx.tokens[valueValue.next])}, where ")" is required after the value of a contract object`, "a contract object is made from exactly one reference.");
      }

      return parsed({ kind: ExprKind.ContractObject, contract: contractValue.node, value: valueValue.node }, valueValue.next + 1);
    });
  });
}
