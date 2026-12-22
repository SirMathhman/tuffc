import { err } from "../../../../diagnostics/result.ts";
import { Operator, TokenKind } from "../../tokenize.ts";
import { RESERVED, describe, malformed, parsed, type Context, type Step } from "../../parse-expr.ts";

/** The fix for type parameters that are not written in angle brackets. */
const TYPE_PARAMS_FIX = `write the type parameters in angle brackets after the name, such as <T, U>.`;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, TYPE_PARAMS_FIX));
}

/**
 * Parses the type parameter names "T, U, ...>" from pos, after the names already in before. The "<"
 * is not part of them. Each name is distinct, and none may name a type already in scope.
 */
export function parseTypeParams(ctx: Context, pos: number, before: readonly string[]): Step<readonly string[]> {
  const name = ctx.tokens[pos];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a type parameter name is required`, "a type parameter is named by a plain name, and the token here is not one.");
  }
  if (before.includes(name.text)) {
    return problem(ctx, `the type parameter "${name.text}" at index ${name.index} is declared twice`, "type parameters have distinct names, and this one already has a parameter.");
  }
  if (ctx.types.has(name.text)) {
    return problem(ctx, `the name "${name.text}" at index ${name.index} is already declared as a type`, "a type parameter stands for its argument inside the declaration, so it cannot have the name of a type in scope.");
  }

  const names = [...before, name.text];
  const next = ctx.tokens[pos + 1];
  if (next?.kind === TokenKind.Comma) return parseTypeParams(ctx, pos + 2, names);
  if (next?.kind === TokenKind.Operator && next.op === Operator.Greater) return parsed(names, pos + 2);

  return problem(ctx, `${describe(ctx.source, next)}, where "," or ">" is required after a type parameter`, "the type parameters are listed in angle brackets, separated by commas.");
}
