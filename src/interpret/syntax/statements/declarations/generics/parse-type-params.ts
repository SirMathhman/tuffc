import { err } from "../../../../../diagnostics/result.ts";
import { COPY_BOUND, TYPE_BOUNDS } from "../../../ast-kinds.ts";
import { TypeKind, type Contract, type TypeBound, type TypeExpr } from "../../../ast.ts";
import { parseTypeArguments } from "../../../types/parse-type.ts";
import { Operator, TokenKind } from "../../../tokenize.ts";
import { RESERVED, describe, malformed, parsed, type Context, type Step } from "../../../parse-expr.ts";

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
 * Parses the type parameters "T, L : USize, copy U, ...>" from pos, after the ones already in before. The "<" is not part of them.
 * Each name is distinct, none may name a type already in scope, and a bound is one of TYPE_BOUNDS, or copy written before the name.
 */
export function parseBoundedTypeParams(ctx: Context, pos: number, before: TypeParamList): Step<TypeParamList> {
  // A "copy" that a name follows bounds that name: its values are copied, not moved.
  const copied = ctx.tokens[pos]?.kind === TokenKind.Identifier && ctx.tokens[pos]?.text === "copy" && ctx.tokens[pos + 1]?.kind === TokenKind.Identifier;
  const at = copied ? pos + 1 : pos;
  const name = ctx.tokens[at];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a type parameter name is required`, "a type parameter is named by a plain name, and the token here is not one.");
  }
  if (before.names.includes(name.text)) {
    return problem(ctx, `the type parameter "${name.text}" at index ${name.index} is declared twice`, "type parameters have distinct names, and this one already has a parameter.");
  }
  if (ctx.types.has(name.text)) {
    return problem(ctx, `the name "${name.text}" at index ${name.index} is already declared as a type`, "a type parameter stands for its argument inside the declaration, so it cannot have the name of a type in scope.");
  }

  const names = [...before.names, name.text];
  if (copied) return afterParam(ctx, at + 1, { names, bounds: [...before.bounds, { name: name.text, bound: COPY_BOUND }] });

  const colon = ctx.tokens[at + 1];
  const bound = colon?.kind === TokenKind.Colon ? ctx.tokens[at + 2] : undefined;
  if (bound?.kind === TokenKind.Identifier && ctx.contracts?.has(bound.text) === true) {
    // The arguments may name the parameters before this one.
    const types = new Map(ctx.types);
    for (const earlier of before.names) types.set(earlier, { kind: TypeKind.Param, name: earlier });

    const contract = parseContractRef({ ...ctx, types }, at + 2);
    if (!contract.ok) return contract;

    return afterParam(ctx, contract.value.next, { names, bounds: [...before.bounds, { name: name.text, bound: bound.text, contract: contract.value.node }] });
  }

  if (colon?.kind === TokenKind.Colon && (bound?.kind !== TokenKind.Identifier || !TYPE_BOUNDS.includes(bound.text))) {
    return problem(ctx, `${describe(ctx.source, bound)}, where a bound is required after ":"`, `a bound is one of ${TYPE_BOUNDS.join(" and ")}, and the token after the colon is not one.`);
  }

  const bounds = bound?.kind === TokenKind.Identifier ? [...before.bounds, { name: name.text, bound: bound.text }] : before.bounds;
  return afterParam(ctx, bound?.kind === TokenKind.Identifier ? at + 3 : at + 1, { names, bounds });
}

/** Parses what follows a type parameter at end: a comma and the next parameter, or the ">" that closes the list. */
function afterParam(ctx: Context, end: number, list: TypeParamList): Step<TypeParamList> {
  const next = ctx.tokens[end];
  if (next?.kind === TokenKind.Comma) return parseBoundedTypeParams(ctx, end + 1, list);
  if (next?.kind === TokenKind.Operator && next.op === Operator.Greater) return parsed(list, end + 1);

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

/** The contract named at pos with its type arguments, such as List<I32>. */
export function parseContractRef(ctx: Context, pos: number): Step<Contract> {
  const token = ctx.tokens[pos];
  const name = token?.kind === TokenKind.Identifier ? token.text : undefined;
  const contract = name === undefined ? undefined : ctx.contracts?.get(name);
  if (contract === undefined) return problem(ctx, `${describe(ctx.source, ctx.tokens[pos])}, where the name of a contract is required`, "only a contract declared earlier can be named here.");

  const angle = ctx.tokens[pos + 1];
  const args = angle?.kind === TokenKind.Operator && angle.op === Operator.Less ? parseTypeArguments(ctx, pos + 1) : parsed<readonly TypeExpr[]>([], pos + 1);
  if (!args.ok) return args;
  if (args.value.node.length !== contract.typeParams.length) {
    return problem(ctx, `"${contract.name}" takes ${contract.typeParams.length} type arguments, but ${args.value.node.length} are given`, "a contract needs one type argument for each of its parameters.");
  }

  return parsed({ ...contract, args: args.value.node }, args.value.next);
}
