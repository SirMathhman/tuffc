import { locateToken } from "../../base/parse-base.ts";
import { locate } from "../../../diagnostics/locate.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err } from "../../../diagnostics/result.ts";
import { describe, malformed, moduleName, parsed, RESERVED, type Context, type Step } from "../../base/parse-base.ts";
import { TokenKind, type IdentifierToken, type Token } from "../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type Expr, type Statement, type TypeExpr } from "../../base/ast.ts";
import { PATH_SEPARATOR } from "../../nodes/ast-kinds.ts";
import { globalTextType, parseType } from "../../types/parse-type.ts";
import { typeName } from "../../types/type-name.ts";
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

/** Whether the tokens at pos start a native import: "let {" followed by the word extern. */
export function opensImport(ctx: Context, pos: number): boolean {
  return isWord(ctx.tokens[pos], "let") && ctx.tokens[pos + 1]?.kind === TokenKind.OpenBrace && isWord(ctx.tokens[pos + 2], "extern");
}

function isWord(token: Token | undefined, text: string): boolean {
  return token?.kind === TokenKind.Identifier && token.text === text;
}

/** Whether an extern fn of the name is declared from pos on, in the same block as pos. */
function declaredAfter(ctx: Context, pos: number, name: string): boolean {
  let depth = 0;
  for (let at = pos; at < ctx.tokens.length && depth >= 0; at++) {
    const kind = ctx.tokens[at]?.kind;
    if (kind === TokenKind.OpenBrace) depth += 1;
    if (kind === TokenKind.CloseBrace) depth -= 1;
    if (depth === 0 && isWord(ctx.tokens[at], "extern") && isWord(ctx.tokens[at + 1], "fn") && isWord(ctx.tokens[at + 2], name)) return true;
  }

  return false;
}

const IMPORT_FIX = "write an import as let { extern get } = extern nativeLib; followed by the signature extern fn get() : I32;.";

function badImport<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, IMPORT_FIX));
}

/**
 * Parses "let { extern NAME, ... } = extern LIBRARY ;" and then the rest of the sequence, in which "extern fn NAME" declares
 * the signature of the function NAME of the library. The import leaves no statement behind. The "let" is at pos.
 */
export function parseImport(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const names: IdentifierToken[] = [];
  let at = pos + 2;
  let more = true;
  while (more) {
    const name = ctx.tokens[at + 1];
    if (!isWord(ctx.tokens[at], "extern") || name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
      return badImport(ctx, `${describe(ctx.source, ctx.tokens[at])}, where "extern" and a name are required in an import`, "an import lists each native name after the word extern, and this part of the list is not one.");
    }

    names.push(name);
    more = ctx.tokens[at + 2]?.kind === TokenKind.Comma;
    at += more ? 3 : 2;
  }

  const library = ctx.tokens[at + 3];
  if (ctx.tokens[at]?.kind !== TokenKind.CloseBrace || ctx.tokens[at + 1]?.kind !== TokenKind.Equals || !isWord(ctx.tokens[at + 2], "extern") || library?.kind !== TokenKind.Identifier || ctx.tokens[at + 4]?.kind !== TokenKind.Semicolon) {
    return badImport(ctx, `the import at ${locateToken(ctx, pos)} does not end in "} = extern LIBRARY;"`, "an import names one native library after its list, and ends with a semicolon.");
  }

  const imports = new Map(ctx.imports);
  for (const name of names) {
    if (imports.has(name.text)) return badImport(ctx, `"${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is imported twice`, "a name stands for one function of one library.");
    if (!declaredAfter(ctx, at + 5, name.text)) return badImport(ctx, `"${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is imported with no extern fn that gives its signature`, "a native function has no Tuff types, so its extern fn must follow the import in the same block.");

    imports.set(name.text, library.text);
  }

  return parseBody({ ...ctx, imports }, opener, at + 5, statements);
}

/** The part of a type that a host cannot pass, named as it is written. Each name is cut as every echoed name is. */
function shown(type: TypeExpr): string {
  return echoInput(typeName(type));
}

/**
 * The part of a type that a host cannot pass, or undefined when a host can pass the whole type: a number, a boolean, Void, or a
 * struct or array of these, all by value. The struct of a fn is not one, since only its fn can build its private state. A struct or
 * array names the refused part inside it, down to the field or element that is refused.
 */
function refusedPart(type: TypeExpr): string | undefined {
  if (type.kind === TypeKind.Sized || type.kind === TypeKind.Bool || type.kind === TypeKind.Void) return undefined;
  if (type.kind === TypeKind.Struct) {
    if (type.satisfied !== undefined) return `${shown(type)}, the struct of a fn`;

    const refused = type.fields.flatMap((field) => {
      const part = refusedPart(field.type);
      return part === undefined ? [] : [`${shown(type)}, whose field "${echoInput(field.name)}" is ${part}`];
    });
    return refused[0];
  }
  if (type.kind === TypeKind.Array && type.slice !== true && type.text !== true) {
    const part = refusedPart(type.element);
    return part === undefined ? undefined : `${shown(type)}, whose elements are ${part}`;
  }

  return shown(type);
}

/** What an extern fn may pass to a host, for a refusal of a type it may not. */
const PASSABLE_WHY = "an extern fn passes numbers, booleans, Void, and structs and arrays of these by value, takes &Str and &[&Str] as parameters, and returns text only as &global Str. This type, or a field of it, is none of these.";
const PASSABLE_FIX = "use only those types in the parameters and the return type, write &Str and &[&Str] only as parameters, and write text results as &global Str; a reference, a function type, or the struct of a fn cannot cross to the host.";

/** Whether a parameter type is &Str, which a host is given as a JS string. */
function hostText(type: TypeExpr): boolean {
  return type.kind === TypeKind.Ref && type.writable !== true && type.referent.kind === TypeKind.Array && type.referent.text === true && type.referent.slice === true;
}

/** Whether a type is &[&Str], a shared reference to a slice of &Str: a host is given it as a JS array of strings. */
function hostTextList(type: TypeExpr): boolean {
  return type.kind === TypeKind.Ref && type.writable !== true && type.referent.kind === TypeKind.Array && type.referent.slice === true && type.referent.text !== true && hostText(type.referent.element);
}

/** The error for an extern fn of a module set that no import gives a library. */
function unimported(ctx: Context, name: string): InterpretTuffError {
  const where = ctx.moduleBody === true && ctx.enclosing !== undefined ? ` of the module "${echoInput(ctx.enclosing.name)}"` : "";

  return interpretError(
    InterpretTuffReason.HostFailure,
    FILES.parse,
    echoInput(ctx.source),
    `the extern fn "${echoInput(name)}"${where} has no import before it`,
    "a source module takes each native function from a library that it names, and no import in scope names this one.",
    `write let { extern ${name} } = extern nativeLib; before it, naming the library that has the function.`,
  );
}

/**
 * Parses "extern fn NAME(params) : TYPE ;" and then the rest of the sequence. The extern is a fn with no body: its body calls the
 * host function NAME, which interpretTuff is given, with the parameters. The "extern" is at pos.
 */
export function parseExtern(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const declared = ctx.tokens[pos + 2];
  const library = declared?.kind === TokenKind.Identifier ? ctx.imports?.get(declared.text) : undefined;
  if (ctx.moduleBody === true && library === undefined && ctx.required === undefined) {
    return err(malformed(ctx.source, `the extern fn at ${locateToken(ctx, pos)} is written in a module, where every member must be out fn`, "a module's members are the out fns that its value reaches, and an extern fn is one only when it is imported from a native library.", "declare the extern fn outside the module, or import it with let { extern get } = extern nativeLib; before it."));
  }

  const name = ctx.tokens[pos + 2];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return err(malformed(ctx.source, `${describe(ctx.source, name)}, where a name is required after "extern fn"`, "an extern fn is declared by a plain name, and the token after fn is not one.", "write the declaration as extern fn get() : I32;, with a plain name after fn."));
  }

  if (ctx.modules.has(name.text)) {
    return err(moduleName(ctx, `the extern fn "${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is named as a module, so it cannot be declared`));
  }

  if (ctx.required !== undefined) {
    if (library === undefined) return err(unimported(ctx, name.text));

    ctx.required.push({ name: name.text, library });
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
  const globalResult = globalTextType(ctx, params.value.next + 1);
  const returned = globalResult ?? (opensVoid(ctx, params.value.next + 1) ? parsed(VOID_TYPE, params.value.next + 2) : parseType(ctx, params.value.next + 1));
  if (!returned.ok) return returned;

  if (globalResult === undefined && hostText(returned.value.node)) {
    return err(malformed(ctx.source, `an extern fn of "${echoInput(name.text)}" returns text, which a host can return only as &global Str, in the declaration at ${locate(ctx.source, name.index)}`, "text that a host returns lives for the whole run, so its type says so with the keyword global, and a plain &Str would promise a lifetime that the host does not give.", `write the return type as &global Str, such as extern fn ${echoInput(name.text)}() : &global Str;.`));
  }

  const failing = params.value.node.flatMap((param) => {
    const part = hostText(param.type) || hostTextList(param.type) ? undefined : refusedPart(param.type);
    return part === undefined ? [] : [{ name: param.name, part }];
  })[0];
  if (failing !== undefined) {
    return err(malformed(ctx.source, `the parameter "${echoInput(failing.name)}" of the extern fn "${echoInput(name.text)}" has the type ${failing.part}, which is a type that a host cannot pass, in the declaration at ${locate(ctx.source, name.index)}`, PASSABLE_WHY, PASSABLE_FIX));
  }

  const returnedPart = globalResult === undefined ? refusedPart(returned.value.node) : undefined;
  if (returnedPart !== undefined) {
    return err(malformed(ctx.source, `the extern fn "${echoInput(name.text)}" returns ${returnedPart}, which is a type that a host cannot pass, in the declaration at ${locate(ctx.source, name.index)}`, PASSABLE_WHY, PASSABLE_FIX));
  }

  const semi = ctx.tokens[returned.value.next];
  if (semi?.kind !== TokenKind.Semicolon) {
    return err(malformed(ctx.source, `${describe(ctx.source, semi)}, where ";" is required after an extern fn`, "an extern fn has no body, so its declaration ends with a semicolon.", `end the declaration with a semicolon, such as extern fn ${name.text}() : I32;.`));
  }

  const texts = params.value.node.filter((param) => hostText(param.type)).map((param) => param.name);
  const lists = params.value.node.filter((param) => hostTextList(param.type)).map((param) => param.name);
  const body: Expr = { kind: ExprKind.Host, name: library === undefined ? name.text : `${library}${PATH_SEPARATOR}${name.text}`, params: params.value.node.map((param) => param.name), texts, lists, global: globalResult !== undefined, returnType: returned.value.node };
  const fn: Statement = { kind: StatementKind.Fn, name: name.text, typeParams: [], params: params.value.node, returnType: returned.value.node, body };

  return parseBody(ctx, opener, returned.value.next + 1, [...statements, fn]);
}
