import { echoInput } from "../../../../diagnostics/diagnostic.ts";
import { err } from "../../../../diagnostics/result.ts";
import { describe, malformed, moduleName, parsed, RESERVED, type Context, type Step } from "../../parse-base.ts";
import { TokenKind, type Token } from "../../tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type Expr, type Statement, type TypeExpr } from "../../ast.ts";
import { parseType } from "../../types/parse-type.ts";
import { opensVoid, parseParams } from "./parse-fn.ts";

/** The return type of a Void extern fn. */
const VOID_TYPE: TypeExpr = { kind: TypeKind.Void };

type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

/** Whether the tokens at pos start an extern fn: the word extern followed by the word fn. */
export function opensExtern(ctx: Context, pos: number): boolean {
  const word = ctx.tokens[pos];
  const next = ctx.tokens[pos + 1];

  return word?.kind === TokenKind.Identifier && word.text === "extern" && next?.kind === TokenKind.Identifier && next.text === "fn";
}

/**
 * Whether a host function can take or return a type: a number, a boolean, Void, or a struct or array of these, all by value.
 * The struct of a fn is not one, since only its fn can build its private state.
 */
function hostType(type: TypeExpr): boolean {
  if (type.kind === TypeKind.Sized || type.kind === TypeKind.Bool || type.kind === TypeKind.Void) return true;
  if (type.kind === TypeKind.Struct) return type.satisfied === undefined && type.fields.every((field) => hostType(field.type));

  return type.kind === TypeKind.Array && type.slice !== true && hostType(type.element);
}

/**
 * Parses "extern fn NAME(params) : TYPE ;" and then the rest of the sequence. The extern is a fn with no body: its body calls the
 * host function NAME, which interpretTuff is given, with the parameters. The "extern" is at pos.
 */
export function parseExtern(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  if (ctx.moduleBody === true) {
    return err(malformed(ctx.source, `the extern fn at index ${ctx.tokens[pos]?.index ?? 0} is written in a module, where every member must be out fn`, "a module's members are the out fns that its value reaches, and no out fn can call an extern fn declared beside it.", "declare the extern fn outside the module."));
  }

  const name = ctx.tokens[pos + 2];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return err(malformed(ctx.source, `${describe(ctx.source, name)}, where a name is required after "extern fn"`, "an extern fn is declared by a plain name, and the token after fn is not one.", "write the declaration as extern fn get() : I32;, with a plain name after fn."));
  }

  if (ctx.modules.has(name.text)) {
    return err(moduleName(ctx, `the extern fn "${echoInput(name.text)}" at index ${name.index} is named as a module, so it cannot be declared`));
  }

  const open = ctx.tokens[pos + 3];
  if (open?.kind !== TokenKind.OpenParen) {
    return err(malformed(ctx.source, `${describe(ctx.source, open)}, where "(" is required after the name of an extern fn`, "an extern fn's parameters are a parenthesized list, and the token after the name is not an opening parenthesis.", `write the parameters in parentheses, such as extern fn ${name.text}() : I32;.`));
  }

  const params = parseParams(ctx, pos + 4, false);
  if (!params.ok) return params;
  if (params.value.node.some((param) => param.out === true)) {
    return err(malformed(ctx.source, `"out" is written before a parameter of the extern fn "${name.text}"`, "out makes a parameter a field of the struct its fn returns, and an extern fn returns what its host gives.", `remove "out", such as extern fn ${name.text}(x : I32) : I32;.`));
  }

  const colon = ctx.tokens[params.value.next];
  if (colon?.kind !== TokenKind.Colon) {
    return err(malformed(ctx.source, `${describe(ctx.source, colon)}, where ":" and the return type are required after the parameters of an extern fn`, "an extern fn states its return type after its parameters, and the colon is missing.", `write the return type after a colon, such as extern fn ${name.text}() : I32;.`));
  }

  // Void is a word in a return type, not a type name.
  const returned = opensVoid(ctx, params.value.next + 1) ? parsed(VOID_TYPE, params.value.next + 2) : parseType(ctx, params.value.next + 1);
  if (!returned.ok) return returned;

  const unsupported = [...params.value.node.map((param) => param.type), returned.value.node].find((type) => !hostType(type));
  if (unsupported !== undefined) {
    return err(malformed(ctx.source, `an extern fn of "${name.text}" takes or returns a type that a host cannot pass`, "an extern fn passes numbers, booleans, Void, and structs and arrays of these by value, and this type, or a field of it, is none of them.", "use only those types in the parameters and the return type; a reference, a function type, or the struct of a fn cannot cross to the host."));
  }

  const semi = ctx.tokens[returned.value.next];
  if (semi?.kind !== TokenKind.Semicolon) {
    return err(malformed(ctx.source, `${describe(ctx.source, semi)}, where ";" is required after an extern fn`, "an extern fn has no body, so its declaration ends with a semicolon.", `end the declaration with a semicolon, such as extern fn ${name.text}() : I32;.`));
  }

  const body: Expr = { kind: ExprKind.Host, name: name.text, params: params.value.node.map((param) => param.name), returnType: returned.value.node };
  const fn: Statement = { kind: StatementKind.Fn, name: name.text, typeParams: [], params: params.value.node, returnType: returned.value.node, body };

  return parseBody(ctx, opener, returned.value.next + 1, [...statements, fn]);
}
