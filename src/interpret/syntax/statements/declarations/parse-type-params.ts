import { err } from "../../../../diagnostics/result.ts";
import { TYPE_BOUNDS } from "../../ast-kinds.ts";
import type { TypeBound } from "../../ast.ts";
import { Operator, TokenKind } from "../../tokenize.ts";
import { RESERVED, describe, malformed, parsed, type Context, type Step } from "../../parse-expr.ts";

/** The fix for type parameters that are not written in angle brackets. */
const TYPE_PARAMS_FIX = `write the type parameters in angle brackets after the name, such as <T, U>.`;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, TYPE_PARAMS_FIX));
}

/** The names of type parameters, and the bounds of the ones that have a bound. */
export interface TypeParamList {
  readonly names: readonly string[];
  readonly bounds: readonly TypeBound[];
}

/**
 * Parses the type parameters "T, L : USize, ...>" from pos, after the ones already in before. The "<" is not part of them.
 * Each name is distinct, none may name a type already in scope, and a bound is one of TYPE_BOUNDS.
 */
export function parseBoundedTypeParams(ctx: Context, pos: number, before: TypeParamList): Step<TypeParamList> {
  const name = ctx.tokens[pos];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a type parameter name is required`, "a type parameter is named by a plain name, and the token here is not one.");
  }
  if (before.names.includes(name.text)) {
    return problem(ctx, `the type parameter "${name.text}" at index ${name.index} is declared twice`, "type parameters have distinct names, and this one already has a parameter.");
  }
  if (ctx.types.has(name.text)) {
    return problem(ctx, `the name "${name.text}" at index ${name.index} is already declared as a type`, "a type parameter stands for its argument inside the declaration, so it cannot have the name of a type in scope.");
  }

  const colon = ctx.tokens[pos + 1];
  const bound = colon?.kind === TokenKind.Colon ? ctx.tokens[pos + 2] : undefined;
  if (colon?.kind === TokenKind.Colon && (bound?.kind !== TokenKind.Identifier || !TYPE_BOUNDS.includes(bound.text))) {
    return problem(ctx, `${describe(ctx.source, bound)}, where a bound is required after ":"`, `a bound is one of ${TYPE_BOUNDS.join(" and ")}, and the token after the colon is not one.`);
  }

  const names = [...before.names, name.text];
  const bounds = bound?.kind === TokenKind.Identifier ? [...before.bounds, { name: name.text, bound: bound.text }] : before.bounds;
  const next = ctx.tokens[bound?.kind === TokenKind.Identifier ? pos + 3 : pos + 1];
  const at = bound?.kind === TokenKind.Identifier ? pos + 4 : pos + 2;
  if (next?.kind === TokenKind.Comma) return parseBoundedTypeParams(ctx, at, { names, bounds });
  if (next?.kind === TokenKind.Operator && next.op === Operator.Greater) return parsed({ names, bounds }, at);

  return problem(ctx, `${describe(ctx.source, next)}, where "," or ">" is required after a type parameter`, "the type parameters are listed in angle brackets, separated by commas.");
}

/**
 * Parses the type parameter names of a struct or an alias, from pos, after the names already in before. A bound is not allowed
 * here, since only a fn takes one.
 */
export function parseTypeParams(ctx: Context, pos: number, before: readonly string[]): Step<readonly string[]> {
  const list = parseBoundedTypeParams(ctx, pos, { names: before, bounds: [] });
  if (!list.ok) return list;
  if (list.value.node.bounds.length > 0) {
    return problem(ctx, `the type parameter "${list.value.node.bounds[0]?.name ?? ""}" has a bound, where a struct or alias has none`, "a bound says what a fn's type parameter may be, and a struct or alias has no such check.");
  }

  return parsed(list.value.node.names, list.value.next);
}
