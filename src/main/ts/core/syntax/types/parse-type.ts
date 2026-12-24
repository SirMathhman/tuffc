import { locate } from "../../diagnostics/locate.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { scanReceiver } from "../base/scan-receiver.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { NUMBER_SUFFIXES, Operator, TokenKind, type Token } from "../base/tokenize.ts";
import { FnMode, TEXT_NAME } from "../nodes/ast-kinds.ts";
import { TypeKind, type Contract, type FnType, type LengthType, type StructType, type TypeExpr } from "../base/ast.ts";
import { describe, fail, isNameToken, malformed, parsed, type Context, type Step } from "../base/parse-base.ts";
import { echoInput } from "../../diagnostics/diagnostic.ts";
import { bindTypes, instantiate, substitute } from "./instantiate.ts";
import { isObjectType, objectType } from "./object-type.ts";

/** The fix for a malformed array type: the length goes after the element type. */
const LENGTH_FIX = `write the length as a plain number after the element type, such as [I32; 2].`;

/**
 * Parses a type after "is" or ":": one type, or several separated by "|", which make a union.
 * A union holds sized types and Bool only, so its members are checked here.
 */
export function parseType(ctx: Context, pos: number): Step<TypeExpr> {
  const first = parseSingleType(ctx, pos);
  if (!first.ok || ctx.tokens[first.value.next]?.kind !== TokenKind.Pipe) return first;

  const members: TypeExpr[] = [...membersOf(first.value.node)];
  let next = first.value.next;
  while (ctx.tokens[next]?.kind === TokenKind.Pipe) {
    const member = parseSingleType(ctx, next + 1);
    if (!member.ok) return member;

    members.push(...membersOf(member.value.node));
    next = member.value.next;
  }

  const index = ctx.tokens[pos]?.index ?? ctx.source.length;
  const other = members.find((member) => member.kind !== TypeKind.Sized && member.kind !== TypeKind.Bool && member.kind !== TypeKind.Struct);
  if (other !== undefined) {
    return err(
      malformed(
        ctx.source,
        `the union at ${locate(ctx.source, index)} has a member that is ${KIND_WORDS.get(other.kind) ?? "another type"}, but a union member must be a sized type, Bool, or a struct`,
        "a union holds a number, a boolean, or a struct, and a reference or array cannot be told apart by its member type at run time.",
        `write the union from sized types, Bool, and structs only, such as U8 | Bool or Some<I32> | None<I32>.`,
      ),
    );
  }

  const repeated = members.findIndex((member, i) =>
    members.slice(0, i).some((earlier) =>
      earlier.kind === TypeKind.Bool ? member.kind === TypeKind.Bool : member.kind === TypeKind.Sized && earlier.kind === TypeKind.Sized && earlier.suffix === member.suffix,
    ),
  );
  if (repeated !== -1) {
    return err(
      malformed(
        ctx.source,
        `the union at ${locate(ctx.source, index)} lists the same member twice`,
        "a union holds each of its members once, so a repeated member says nothing new.",
        `remove the repeated member, such as U8 | Bool instead of U8 | U8 | Bool.`,
      ),
    );
  }

  return parsed({ kind: TypeKind.Union, members }, next);
}

/** The words that name a kind of type in a union member error, which a union may not hold. */
const KIND_WORDS: ReadonlyMap<TypeKind, string> = new Map<TypeKind, string>([
  [TypeKind.Ref, "a reference"],
  [TypeKind.Array, "an array"],
  [TypeKind.Struct, "a struct"],
  [TypeKind.Param, "a type parameter"],
  [TypeKind.Char, "a Char"],
]);

/**
 * Parses the type arguments of a generic alias, from pos after its name, and gives the type the alias
 * stands for with each parameter replaced by its argument.
 */
function parseAliasUse(ctx: Context, name: string, alias: TypeExpr, params: readonly string[], pos: number): Step<TypeExpr> {
  const open = ctx.tokens[pos];
  if (open?.kind !== TokenKind.Operator || open.op !== Operator.Less) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, open)}, where the type arguments of "${name}" are required`,
        `"${name}" is a generic type alias, and its name must be followed by one type argument for each parameter.`,
        `write its arguments in angle brackets, such as ${name}<U8>.`,
      ),
    );
  }

  const args = parseArguments(ctx, pos + 1, []);
  if (!args.ok) return args;

  const wanted = params.length;
  const given = args.value.node.length;
  if (given !== wanted) {
    return err(
      malformed(
        ctx.source,
        `"${name}" takes ${wanted} type ${wanted === 1 ? "argument" : "arguments"}, but ${given} ${given === 1 ? "is" : "are"} given`,
        `a generic type alias needs exactly one type argument for each parameter it declares, and this use gives ${given === 1 ? "one" : given}.`,
        `give ${wanted} type ${wanted === 1 ? "argument" : "arguments"}, such as ${name}<${params.map(() => "U8").join(", ")}>.`,
      ),
    );
  }

  return parsed(substitute(alias, bindTypes(params, args.value.node)), args.value.next);
}

/**
 * Parses the type arguments "<A, B, ...>" of a generic struct, with "<" at pos, and gives the
 * instance of the struct for them. A generic struct's name must be followed by its arguments.
 */
export function parseInstance(ctx: Context, generic: StructType, pos: number): Step<StructType> {
  const open = ctx.tokens[pos];
  if (open?.kind !== TokenKind.Operator || open.op !== Operator.Less) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, open)}, where the type arguments of "${generic.name}" are required`,
        `"${generic.name}" is a generic struct, and a generic struct's name must be followed by one type argument for each parameter.`,
        `write its arguments in angle brackets, such as ${generic.name}<U8>.`,
      ),
    );
  }

  const args = parseArguments(ctx, pos + 1, []);
  if (!args.ok) return args;

  const wanted = generic.params.length;
  const given = args.value.node.length;
  if (given !== wanted) {
    return err(
      malformed(
        ctx.source,
        `"${generic.name}" takes ${wanted} type ${wanted === 1 ? "argument" : "arguments"}, but ${given} ${given === 1 ? "is" : "are"} given`,
        `a generic struct needs exactly one type argument for each parameter it declares, and this use gives ${given === 1 ? "one" : given}.`,
        `give ${wanted} type ${wanted === 1 ? "argument" : "arguments"}, such as ${generic.name}<${generic.params.map(() => "U8").join(", ")}>.`,
      ),
    );
  }

  return parsed(instantiate(generic, args.value.node), args.value.next);
}

/**
 * Parses the type arguments "<A, B, ...>" of a generic call, with "<" at pos, in the order given.
 * Only a list that is followed by "(" is a call, so the caller reads it as a lookahead.
 */
export function parseTypeArguments(ctx: Context, pos: number): Step<readonly TypeExpr[]> {
  const open = ctx.tokens[pos];
  if (open?.kind !== TokenKind.Operator || open.op !== Operator.Less) {
    return fail(ctx, `${describe(ctx.source, open)}, where "<" is required before type arguments`, "type arguments are listed in angle brackets after the name of a function.");
  }

  return parseArguments(ctx, pos + 1, []);
}

/** The error for a length parameter that is used where a type is required, or undefined when the name is not one. */
function lengthAsTypeProblem(ctx: Context, word: string | undefined, named: TypeExpr | undefined): InterpretTuffError | undefined {
  if (word === undefined || named?.kind !== TypeKind.Param || named.bound !== "USize") return undefined;

  return malformed(
    ctx.source,
    `${word} is a length parameter, where a type is required`,
    "a parameter with the bound USize stands for a length, such as the 3 in [I32; 3], and a length is not a type.",
    `use ${word} as a length, such as [I32; ${word}], or declare it with the bound Int to make it a type.`,
  );
}

/** The error for a type parameter that is the length of an array type without the bound USize, or undefined when it is not one. */
function lengthBoundProblem(ctx: Context, word: string | undefined, entry: TypeExpr | undefined): InterpretTuffError | undefined {
  if (word === undefined || entry?.kind !== TypeKind.Param || entry.bound === "USize") return undefined;

  return malformed(
    ctx.source,
    `${word} is a type parameter ${entry.bound === undefined ? "with no bound" : `with the bound ${entry.bound}`}, where the length of an array type must be a plain number or a length parameter with the bound USize`,
    "a length parameter stands for a length that a call gives, so it must be declared with the bound USize, and a struct or alias takes none.",
    `declare ${word} with the bound USize in a fn, such as fn g<${word} : USize>(...), or write the length as a plain number.`,
  );
}

/** Parses one type argument, or a length, which is a plain number such as 3 in computeSum<I32, 3>(). */
function parseArgument(ctx: Context, pos: number): Step<TypeExpr> {
  const number = ctx.tokens[pos];
  // A length parameter of the calling fn is passed on as a length, such as M in first<T, M>(x).
  const word = number?.kind === TokenKind.Identifier ? ctx.types.get(number.text) : undefined;
  if (word?.kind === TypeKind.Param && word.bound === "USize") return parsed(word, pos + 1);
  if (number?.kind !== TokenKind.Number || !/^[0-9]+$/.test(number.text)) return parseType(ctx, pos);

  const length: LengthType = { kind: TypeKind.Length, length: BigInt(number.text) };
  return parsed(length, pos + 1);
}

/** Parses the type arguments from pos through the ">", after the ones already parsed in before. */
function parseArguments(ctx: Context, pos: number, before: readonly TypeExpr[]): Step<readonly TypeExpr[]> {
  const arg = parseArgument(ctx, pos);
  if (!arg.ok) return arg;

  const args = [...before, arg.value.node];
  const next = ctx.tokens[arg.value.next];
  if (next?.kind === TokenKind.Comma) return parseArguments(ctx, arg.value.next + 1, args);
  if (next?.kind === TokenKind.Operator && next.op === Operator.Greater) return parsed(args, arg.value.next + 1);

  return fail(
    ctx,
    `${describe(ctx.source, next)}, where "," or ">" is required after a type argument`,
    "the argument list has no comma or closing angle bracket after this argument.",
  );
}

/** The contract named at pos with its type arguments, such as List<I32>. */
export function parseContractRef(ctx: Context, pos: number): Step<Contract> {
  const token = ctx.tokens[pos];
  const name = token?.kind === TokenKind.Identifier ? token.text : undefined;
  const contract = name === undefined ? undefined : ctx.contracts?.get(name);
  if (contract === undefined) return fail(ctx, `${describe(ctx.source, token)}, where the name of a contract is required`, "only a contract declared earlier can be named here.");

  const angle = ctx.tokens[pos + 1];
  const args = angle?.kind === TokenKind.Operator && angle.op === Operator.Less ? parseTypeArguments(ctx, pos + 1) : parsed<readonly TypeExpr[]>([], pos + 1);
  if (!args.ok) return args;
  if (args.value.node.length !== contract.typeParams.length) {
    return fail(ctx, `"${contract.name}" takes ${contract.typeParams.length} type arguments, but ${args.value.node.length} are given`, "a contract needs one type argument for each of its parameters.");
  }

  return parsed({ ...contract, args: args.value.node }, args.value.next);
}

/** Parses the name of a contract as a type: the type of a contract object, writable when mut was written before the name. */
function parseObjectType(ctx: Context, pos: number, writable: boolean): Step<TypeExpr> {
  const contract = parseContractRef(ctx, pos);
  return contract.ok ? parsed(objectType(contract.value.node, writable), contract.value.next) : contract;
}

/** The type written mut NAME, a contract object made from &mut, or undefined when the tokens at pos are not one. */
function writableObjectType(ctx: Context, pos: number): Step<TypeExpr> | undefined {
  const word = ctx.tokens[pos];
  const name = ctx.tokens[pos + 1];
  if (word?.kind !== TokenKind.Identifier || word.text !== "mut" || name?.kind !== TokenKind.Identifier || ctx.contracts?.has(name.text) !== true) return undefined;

  return parseObjectType(ctx, pos + 1, true);
}

/** The members a parsed type adds to a union. A union inside a union contributes its own members, so a union alias can be a member. */
function membersOf(type: TypeExpr): readonly TypeExpr[] {
  return type.kind === TypeKind.Union ? type.members : [type];
}

/** Parses "[L]" after Str, with L a number or a length parameter. Str with no length is written only behind &, as &Str. */
function parseTextType(ctx: Context, pos: number): Step<TypeExpr> {
  const open = ctx.tokens[pos];
  const token = ctx.tokens[pos + 1];
  const word = token?.kind === TokenKind.Identifier ? token.text : undefined;
  const entry = word === undefined ? undefined : ctx.types.get(word);
  const unbounded = lengthBoundProblem(ctx, word, entry);
  if (unbounded !== undefined) return err(unbounded);

  const lengthParam = entry?.kind === TypeKind.Param ? word : undefined;
  const number = token?.kind === TokenKind.Number && /^[0-9]+$/.test(token.text) ? BigInt(token.text) : undefined;
  if (open?.kind !== TokenKind.OpenBracket || (number === undefined && lengthParam === undefined) || ctx.tokens[pos + 2]?.kind !== TokenKind.CloseBracket) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, open)}, where "[" and the length of ${TEXT_NAME} are required`,
        `${TEXT_NAME} has no length of its own, so a value of it is written ${TEXT_NAME}[L], and only a reference may leave the length out, as &${TEXT_NAME}.`,
        `write the length, such as ${TEXT_NAME}[2], or write &${TEXT_NAME} for text of any length.`,
      ),
    );
  }

  return parsed({ kind: TypeKind.Array, element: { kind: TypeKind.Char }, length: number ?? 0n, lengthParam, text: true }, pos + 3);
}

/** &Str: a view of text of any length. Undefined when the tokens are not Str with no length. */
function textSliceType(ctx: Context, pos: number): Step<TypeExpr> | undefined {
  const token = ctx.tokens[pos];
  if (token?.kind !== TokenKind.Identifier || token.text !== TEXT_NAME || ctx.tokens[pos + 1]?.kind === TokenKind.OpenBracket) return undefined;

  return parsed({ kind: TypeKind.Array, element: { kind: TypeKind.Char }, length: 0n, slice: true, text: true }, pos + 1);
}

/**
 * &global Str, the text a host returns for the whole run. Only an extern fn's return type may write it, so it is read here and
 * nowhere else. Undefined when the tokens at pos are not &global Str.
 */
export function globalTextType(ctx: Context, pos: number): Step<TypeExpr> | undefined {
  const global = ctx.tokens[pos + 1];
  if (ctx.tokens[pos]?.kind !== TokenKind.Ampersand || global?.kind !== TokenKind.Identifier || global.text !== "global") return undefined;

  const text = textSliceType(ctx, pos + 2);
  return text?.ok ? parsed({ kind: TypeKind.Ref, referent: text.value.node, writable: false }, text.value.next) : text;
}

/** A type named by a word of the language: a sized type, Bool, Char, or Str[L]. Undefined when the tokens at pos are none. */
function builtInType(ctx: Context, pos: number): Step<TypeExpr> | undefined {
  const token = ctx.tokens[pos];
  if (token?.kind !== TokenKind.Identifier) return undefined;
  if (NUMBER_SUFFIXES.includes(token.text)) return parsed({ kind: TypeKind.Sized, suffix: token.text }, pos + 1);
  if (token.text === "Bool") return parsed({ kind: TypeKind.Bool }, pos + 1);
  if (token.text === "Char") return parsed({ kind: TypeKind.Char }, pos + 1);

  return token.text === TEXT_NAME ? parseTextType(ctx, pos + 1) : undefined;
}

/** Parses one type that is not a union: a sized type, Bool, a reference, an array, an alias, or a struct. */
function parseSingleType(ctx: Context, pos: number): Step<TypeExpr> {
  const token = ctx.tokens[pos];
  // (A, B) => R is FnOnce, &(A, B) => R is Fn, and &mut (A, B) => R is FnMut.
  if (token?.kind === TokenKind.OpenParen) return parseFnType(ctx, pos + 1, FnMode.FnOnce);
  if (token?.kind === TokenKind.Ampersand && ctx.tokens[pos + 1]?.kind === TokenKind.OpenParen) return parseFnType(ctx, pos + 2, FnMode.Fn);

  const mut = ctx.tokens[pos + 1];
  if (token?.kind === TokenKind.Ampersand && mut?.kind === TokenKind.Identifier && mut.text === "mut" && ctx.tokens[pos + 2]?.kind === TokenKind.OpenParen) {
    return parseFnType(ctx, pos + 3, FnMode.FnMut);
  }
  if (token?.kind === TokenKind.Ampersand) return parseRefType(ctx, pos + 1);
  // "&&" is one token, so &&T is read here as a reference to a reference.
  if (token?.kind === TokenKind.Operator && token.op === Operator.And) {
    const inner = parseRefType(ctx, pos + 1);

    return inner.ok ? parsed({ kind: TypeKind.Ref, referent: inner.value.node, writable: false }, inner.value.next) : inner;
  }

  const scalar = builtInType(ctx, pos);
  if (scalar !== undefined) return scalar;

  const object = writableObjectType(ctx, pos);
  if (object !== undefined) return object;

  const word = isNameToken(token) ? token.text : undefined;
  const named = word !== undefined ? ctx.types.get(word) : undefined;
  const aliasParams = word !== undefined ? ctx.aliasParams.get(word) : undefined;
  if (named?.kind === TypeKind.Struct && named.params.length > 0) return parseInstance(ctx, named, pos + 1);
  if (word !== undefined && named !== undefined && aliasParams !== undefined) return parseAliasUse(ctx, word, named, aliasParams, pos + 1);

  const asType = lengthAsTypeProblem(ctx, word, named);
  if (asType !== undefined) return err(asType);
  if (named !== undefined) return parsed(named, pos + 1);
  if (word !== undefined && ctx.contracts?.has(word) === true) return parseObjectType(ctx, pos, false);
  if (token?.kind !== TokenKind.OpenBracket) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, token)}, where a type is required`,
        "a type position needs a sized type, Bool, an array type, a reference, an alias, or a struct name, and the token is none of these.",
        `write a sized type such as U8, Bool, an array type such as [U8; 2], a reference type such as &U8, or a type alias or struct declared earlier.`,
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
        "an array type is written [T; N], and the element type is not followed by a semicolon. A slice [T], which has no length, is written only behind &, as in &[T].",
        LENGTH_FIX,
      ),
    );
  }

  const lengthName = ctx.tokens[element.value.next + 1];
  const lengthWord = lengthName?.kind === TokenKind.Identifier ? lengthName.text : undefined;
  const lengthEntry = lengthWord === undefined ? undefined : ctx.types.get(lengthWord);
  const unbounded = lengthBoundProblem(ctx, lengthWord, lengthEntry);
  if (unbounded !== undefined) return err(unbounded);

  const lengthParam = lengthEntry?.kind === TypeKind.Param ? lengthWord : undefined;
  const length = ctx.tokens[element.value.next + 1];
  if (lengthParam === undefined && (length?.kind !== TokenKind.Number || !/^[0-9]+$/.test(length.text))) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, length)}, where the length of an array type must be a plain number`,
        "the length is part of the type, so it must be a number written out, not a name or an expression.",
        LENGTH_FIX,
      ),
    );
  }
  if (length?.kind === TokenKind.Number && BigInt(length.text) === 0n) {
    return err(
      malformed(
        ctx.source,
        "the length of an array type is 0, but an array always has at least one element, so no array can match this type",
        "an array holds at least one element, so a type with length 0 describes no value.",
        `write a length of at least 1, such as [I32; 1].`,
      ),
    );
  }

  const close = ctx.tokens[element.value.next + 2];
  if (close?.kind !== TokenKind.CloseBracket) {
    return fail(ctx, `${describe(ctx.source, close)}, where "]" is required to close an array type`, "the bracket opened for this array type has no matching closing bracket.");
  }

  const value = length?.kind === TokenKind.Number ? BigInt(length.text) : 0n;
  return parsed({ kind: TypeKind.Array, element: element.value.node, length: value, lengthParam }, element.value.next + 3);
}

/** Parses the parameter types of a function type from pos, after its "(", then => and the result type. */
function parseFnType(ctx: Context, pos: number, mode: FnMode): Step<TypeExpr> {
  const params = parseFnParams(ctx, pos, []);
  if (!params.ok) return params;

  const arrow = ctx.tokens[params.value.next];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return fail(ctx, `${describe(ctx.source, arrow)}, where "=>" is required in a function type`, "a function type is its parameter types, then => and the result type, such as (I32, I32) => I32.");
  }

  // Void is a word of a return type, not a type name, so a function type takes it the same way.
  const resultWord = ctx.tokens[params.value.next + 1];
  const isVoid = resultWord?.kind === TokenKind.Identifier && resultWord.text === "Void";
  const result = isVoid ? parsed<TypeExpr>({ kind: TypeKind.Void }, params.value.next + 2) : parseType(ctx, params.value.next + 1);
  if (!result.ok) return result;

  const fnType: FnType = { kind: TypeKind.Fn, mode, params: params.value.node, result: result.value.node };
  return parsed(fnType, result.value.next);
}

/** Parses the parameter types from pos through the ")" that closes them. */
function parseFnParams(ctx: Context, pos: number, before: readonly TypeExpr[]): Step<readonly TypeExpr[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseParen) return parsed(before, pos + 1);

  const param = receiverType(ctx, pos) ?? parseType(ctx, pos);
  if (!param.ok) return param;

  const params = [...before, param.value.node];
  const next = ctx.tokens[param.value.next];
  if (next?.kind === TokenKind.Comma) return parseFnParams(ctx, param.value.next + 1, params);
  if (next?.kind === TokenKind.CloseParen) return parsed(params, param.value.next + 1);

  return fail(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after a parameter type`, "the parameter types of a function type are separated by commas and end at a closing parenthesis.");
}

/**
 * Parses a type written as a receiver, as a parameter of a function type or after "is": NAME.this for the struct NAME, &NAME.this for a reference to it, or
 * &mut NAME.this for a mutable one, as a receiver is written in a fn. Undefined when the tokens at pos are not one.
 */
export function receiverType(ctx: Context, pos: number): Step<TypeExpr> | undefined {
  const scan = scanReceiver(ctx, pos);
  const name = scan.form?.name;
  if (scan.form === undefined || name === undefined) return undefined;

  const struct = ctx.types.get(name.text);
  if (struct?.kind !== TypeKind.Struct) return fail(ctx, `"${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is not a struct in scope, where a receiver type is required`, "a receiver type names a struct, which must be declared before the type that uses it.");

  return parsed(scan.reference ? { kind: TypeKind.Ref, referent: struct, writable: scan.writable } : struct, scan.form.next);
}

/** The slice type [T] at pos, which is written only behind a reference. Undefined when the tokens are not one. */
function sliceType(ctx: Context, pos: number): Step<TypeExpr> | undefined {
  if (ctx.tokens[pos]?.kind !== TokenKind.OpenBracket) return undefined;

  const element = parseType(ctx, pos + 1);
  if (!element.ok || ctx.tokens[element.value.next]?.kind !== TokenKind.CloseBracket) return undefined;

  return parsed({ kind: TypeKind.Array, element: element.value.node, length: 0n, slice: true }, element.value.next + 1);
}

/**
 * The error for global written after a "&" where only an extern fn's return type may write it, such as in a let or a parameter.
 * Undefined when the tokens at pos do not write it that way.
 */
function misplacedGlobal(ctx: Context, pos: number): InterpretTuffError | undefined {
  const token = ctx.tokens[pos];
  const next = ctx.tokens[pos + 1];
  if (token?.kind !== TokenKind.Identifier || token.text !== "global" || ctx.types.has("global")) return undefined;
  if (next?.kind !== TokenKind.Identifier && next?.kind !== TokenKind.OpenBracket) return undefined;

  return malformed(
    ctx.source,
    `global is written only in the return type of an extern fn, as &global Str, but it is written at ${locate(ctx.source, token.index)}`,
    "global marks text that a host returns for the whole run, and only the result of an extern fn can be that text.",
    "write &Str here; a global result of an extern fn fits it.",
  );
}

/** Parses "[mut] T" after the "&" of a reference type. */
function parseRefType(ctx: Context, pos: number): Step<TypeExpr> {
  const word = ctx.tokens[pos];
  const writable = word?.kind === TokenKind.Identifier && word.text === "mut";
  const at = writable ? pos + 1 : pos;
  const misplaced = misplacedGlobal(ctx, at);
  if (misplaced !== undefined) return err(misplaced);

  const referent = sliceType(ctx, at) ?? textSliceType(ctx, at) ?? parseSingleType(ctx, at);
  if (!referent.ok) return referent;

  // &mut List<I32> reaches an object that was itself made from &mut, since its methods may change what it refers to.
  const inner = referent.value.node;
  const held = writable && isObjectType(inner) ? { ...inner, writable } : inner;
  return parsed({ kind: TypeKind.Ref, referent: held, writable }, referent.value.next);
}
