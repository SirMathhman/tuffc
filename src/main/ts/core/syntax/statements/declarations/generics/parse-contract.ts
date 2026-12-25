// contract NAME<T, ...> { fn name(...) : TYPE; ... } and type NAME [<T, ...>] satisfies CONTRACT;.
import { err } from "../../../../diagnostics/result.ts";
import { Operator, TokenKind } from "../../../base/tokenize.ts";
import { StatementKind, TypeKind, type Contract, type ContractMethod, type ContractParam, type Statement, type TypeExpr } from "../../../base/ast.ts";
import { parseContractRef, parseType } from "../../../types/parsing/parse-type.ts";
import { bindTypes, substitute, type Bindings } from "../../../types/instantiate.ts";
import { sameType } from "../../../types/same-type.ts";
import { RESERVED, describe, malformed, memberNameProblem, parsed, voidResult, type Context, type Step } from "../../../base/parse-base.ts";
import { parseBoundedTypeParams, parseTypeParams } from "./parse-type-params.ts";

const CONTRACT_FIX = `write a contract as contract List<T> { fn add(&mut this, element : T) : Bool; fn size() : USize; }`;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, CONTRACT_FIX));
}

function wordAt(ctx: Context, pos: number): string | undefined {
  const token = ctx.tokens[pos];
  return token?.kind === TokenKind.Identifier ? token.text : undefined;
}

/** The position after a receiver, and whether it may change the struct. */
interface Receiver {
  readonly mutates: boolean;
  readonly next: number;
}

/** The receiver written &mut this, &this, or this at pos. */
function receiverAt(ctx: Context, pos: number): Receiver | undefined {
  const amp = ctx.tokens[pos]?.kind === TokenKind.Ampersand;
  const mutates = amp && wordAt(ctx, pos + 1) === "mut";
  const at = amp ? pos + (mutates ? 2 : 1) : pos;
  return wordAt(ctx, at) === "this" ? { mutates, next: at + 1 } : undefined;
}

/** Parses the parameters of a contract method from pos, after the ones already in before, through the ")". */
function parseMethodParams(ctx: Context, pos: number, before: readonly ContractParam[]): Step<readonly ContractParam[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseParen) return parsed(before, pos + 1);

  const name = wordAt(ctx, pos);
  if (name === undefined || RESERVED.has(name) || ctx.tokens[pos + 1]?.kind !== TokenKind.Colon) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[pos])}, where a parameter written NAME : TYPE is required`, "each parameter of a contract method is its name, a colon, and its type.");
  }

  const type = parseType(ctx, pos + 2);
  return type.andThen((typeValue) => {
    const params = [...before, { name, type: typeValue.node }];
    const next = ctx.tokens[typeValue.next];
    if (next?.kind === TokenKind.Comma) return parseMethodParams(ctx, typeValue.next + 1, params);
    if (next?.kind === TokenKind.CloseParen) return parsed(params, typeValue.next + 1);

    return problem(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after a parameter`, "the parameter list has no comma or closing parenthesis after this parameter.");
  });
}

/** Parses "fn NAME ( [receiver,] params ) : TYPE ;" at pos. */
function parseMethod(ctx: Context, pos: number): Step<ContractMethod> {
  const name = wordAt(ctx, pos + 1);
  if (wordAt(ctx, pos) !== "fn" || name === undefined || RESERVED.has(name) || ctx.tokens[pos + 2]?.kind !== TokenKind.OpenParen) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[pos])}, where a method written fn NAME(...) : TYPE; is required`, "a contract lists the methods a type must have, and each starts with fn and its name.");
  }

  const refused = memberNameProblem(ctx, ctx.tokens[pos + 1]);
  if (refused !== undefined) return err(refused);

  const receiver = receiverAt(ctx, pos + 3);
  const after = receiver === undefined ? pos + 3 : receiver.next;
  const start = receiver !== undefined && ctx.tokens[after]?.kind === TokenKind.Comma ? after + 1 : after;
  const params = parseMethodParams(ctx, start, []);
  return params.andThen((paramsValue) => {
    if (ctx.tokens[paramsValue.next]?.kind !== TokenKind.Colon) {
      return problem(ctx, `${describe(ctx.source, ctx.tokens[paramsValue.next])}, where ":" and a return type are required`, "a contract method has no body to take a type from, so it writes its return type.");
    }

    return (voidResult(ctx, paramsValue.next + 1) ?? parseType(ctx, paramsValue.next + 1)).andThen((result) => {
      if (ctx.tokens[result.next]?.kind !== TokenKind.Semicolon) {
        return problem(ctx, `${describe(ctx.source, ctx.tokens[result.next])}, where ";" is required after a contract method`, "a contract method is only a signature, which a semicolon ends.");
      }

      return parsed({ name, mutates: receiver?.mutates === true, params: paramsValue.node, returnType: result.node }, result.next + 1);
    });
  });
}

function parseMethods(ctx: Context, pos: number, before: readonly ContractMethod[]): Step<readonly ContractMethod[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseBrace) return parsed(before, pos + 1);

  return parseMethod(ctx, pos).andThen((method) => {
    if (before.some((each) => each.name === method.node.name)) return problem(ctx, `the contract method "${method.node.name}" is declared twice`, "a contract names each method once.");

    return parseMethods(ctx, method.next, [...before, method.node]);
  });
}

/** Parses the contract declaration at pos. */
export function parseContract(ctx: Context, pos: number): Step<Contract> {
  const name = wordAt(ctx, pos + 1);
  if (name === undefined || RESERVED.has(name) || ctx.types.has(name) || ctx.contracts?.has(name) === true) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[pos + 1])}, where a new name is required after "contract"`, "a contract is declared by a plain name that no type or contract already has.");
  }

  const angle = ctx.tokens[pos + 2];
  const typeParams = angle?.kind === TokenKind.Operator && angle.op === Operator.Less ? parseTypeParams(ctx, pos + 3, []) : parsed<readonly string[]>([], pos + 2);
  return typeParams.andThen((typeParamsValue) => {
    if (ctx.tokens[typeParamsValue.next]?.kind !== TokenKind.OpenBrace) return problem(ctx, `${describe(ctx.source, ctx.tokens[typeParamsValue.next])}, where "{" is required after the name of a contract`, "the methods of a contract are listed in braces.");

    const types = new Map(ctx.types);
    for (const param of typeParamsValue.node) types.set(param, { kind: TypeKind.Param, name: param });

    const methods = parseMethods({ ...ctx, types }, typeParamsValue.next + 1, []);
    return methods.andThen((methodsValue) => parsed({ id: ctx.tokens[pos + 1]?.index ?? 0, name, typeParams: typeParamsValue.node, args: [], methods: methodsValue.node }, methodsValue.next));
  });
}

/** Whether the "type" at pos opens type NAME [<...>] satisfies CONTRACT; rather than an alias. */
export function opensSatisfies(ctx: Context, pos: number): boolean {
  for (let at = pos + 2; at < ctx.tokens.length; at++) {
    const kind = ctx.tokens[at]?.kind;
    if (kind === TokenKind.Equals || kind === TokenKind.Semicolon) return false;
    if (wordAt(ctx, at) === "satisfies") return true;
  }

  return false;
}

/** Parses "type NAME [<T, ...>] satisfies CONTRACT;", which is recorded on the struct that NAME builds. */
export function parseSatisfies(ctx: Context, pos: number): Step<Statement> {
  const name = wordAt(ctx, pos + 1);
  const struct = name === undefined ? undefined : ctx.types.get(name);
  if (struct?.kind !== TypeKind.Struct || struct.satisfied === undefined) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[pos + 1])}, where the name of a struct-fn is required before "satisfies"`, "only a fn that ends in this builds a struct with methods, which a contract asks for.");
  }

  const { satisfied } = struct;

  // The names written after NAME stand for the parameters of the struct-fn, in order. They may be its own names, so those are
  // not taken as types in scope here.
  const outer = new Map(ctx.types);
  for (const param of struct.params) outer.delete(param);

  const angle = ctx.tokens[pos + 2];
  return (angle?.kind === TokenKind.Operator && angle.op === Operator.Less
    ? parseBoundedTypeParams({ ...ctx, types: outer }, pos + 3, { names: [], bounds: [] })
    : parsed({ names: [], bounds: [] }, pos + 2)).andThen((list) => {
      const { names, bounds } = list.node;
      const at = list.next;
      if (wordAt(ctx, at) !== "satisfies") return problem(ctx, `${describe(ctx.source, ctx.tokens[at])}, where "satisfies" is required`, "satisfies follows the name of the struct-fn and its type parameters.");
      if (names.length !== struct.params.length) return problem(ctx, `"${struct.name}" has ${struct.params.length} type parameters, but ${names.length} are named before "satisfies"`, "each parameter of the struct-fn is named once, in order.");

      const own = bindTypes(names, struct.params.map((param): TypeExpr => ({ kind: TypeKind.Param, name: param })));
      const differs = struct.params.find((param, index) => {
        const bound = bounds.find((each) => each.name === names[index]);
        const declared = struct.declared?.[index];
        return declared?.kind !== TypeKind.Param || declared.bound !== bound?.bound || !sameContract(declared.contract, bound?.contract, own);
      });
      if (differs !== undefined) return problem(ctx, `the bound of "${differs}" before "satisfies" is not the one "${struct.name}" declares`, "the type parameters are written again with the bounds that the struct-fn gives them.");

      const types = new Map(ctx.types);
      for (const each of names) types.set(each, { kind: TypeKind.Param, name: each });

      const contract = parseContractRef({ ...ctx, types }, at + 1);
      return contract.andThen((contractValue) => {
        if (ctx.tokens[contractValue.next]?.kind !== TokenKind.Semicolon) return problem(ctx, `${describe(ctx.source, ctx.tokens[contractValue.next])}, where ";" is required after "satisfies"`, "the declaration ends with a semicolon.");

        const ref = { ...contractValue.node, args: contractValue.node.args.map((arg) => substitute(arg, own)) };
        satisfied.push(ref);
        return parsed({ kind: StatementKind.Satisfies, struct, contract: ref }, contractValue.next + 1);
      });
    });
}

/** Whether a struct-fn's contract bound is the one written before "satisfies", whose names own renames to the struct-fn's. */
function sameContract(declared: Contract | undefined, written: Contract | undefined, own: Bindings): boolean {
  if (declared === undefined || written === undefined) return declared === written;

  return declared.id === written.id && declared.args.every((arg, index) => {
    const given = written.args[index];
    return given !== undefined && sameType(substitute(given, own), arg);
  });
}
