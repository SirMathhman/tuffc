import { locateToken } from "../../base/parse-base.ts";
import { locate } from "../../../diagnostics/locate.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok } from "../../../diagnostics/result.ts";
import { describe, malformed, moduleName, parsed, RESERVED, voidResult, type Context, type Step } from "../../base/parse-base.ts";
import { Operator, TokenKind, type IdentifierToken, type Token } from "../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type Expr, type Statement, type StructType, type TypeExpr } from "../../base/ast.ts";
import { PATH_SEPARATOR } from "../../nodes/ast-kinds.ts";
import { globalTextType, parseType } from "../../types/parsing/parse-type.ts";
import { PASSABLE_WHY, hostText, hostTextList, refusedPart } from "../../types/host-types.ts";
import { parseBoundedTypeParams, parseTypeParams, withTypeParams } from "./generics/parse-type-params.ts";
import { parseParams } from "./fns/parse-fn.ts";

/** The return type of a Void extern fn. */
const VOID_TYPE: TypeExpr = { kind: TypeKind.Void };

type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

/** Whether the tokens at pos start an extern fn or an extern type: the word extern followed by the word fn or type. */
export function opensExtern(ctx: Context, pos: number): boolean {
  const word = ctx.tokens[pos];
  const next = ctx.tokens[pos + 1];

  return word?.kind === TokenKind.Identifier && word.text === "extern" && next?.kind === TokenKind.Identifier && (next.text === "fn" || next.text === "type");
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
  // The "extern" before each name, which an error about the name points from.
  const words: (Token | undefined)[] = [];
  let at = pos + 2;
  let more = true;
  while (more) {
    const name = ctx.tokens[at + 1];
    if (!isWord(ctx.tokens[at], "extern") || name?.kind !== TokenKind.Identifier) return unlisted(ctx, ctx.tokens[at]);

    words.push(ctx.tokens[at]);
    names.push(name);
    more = ctx.tokens[at + 2]?.kind === TokenKind.Comma;
    at += more ? 3 : 2;
  }

  const library = ctx.tokens[at + 3];
  if (ctx.tokens[at]?.kind !== TokenKind.CloseBrace || ctx.tokens[at + 1]?.kind !== TokenKind.Equals || !isWord(ctx.tokens[at + 2], "extern") || (library?.kind !== TokenKind.Identifier && library?.kind !== TokenKind.Path) || ctx.tokens[at + 4]?.kind !== TokenKind.Semicolon) {
    return badImport(ctx, `the import at ${locateToken(ctx, pos)} does not end in "} = extern LIBRARY;"`, "an import names one native library after its list, and ends with a semicolon.");
  }

  const listed = names.map((name) => name.text);
  const repeated = names.find((name, index) => listed.indexOf(name.text) !== index);
  if (repeated !== undefined) return importedTwice(ctx, repeated);

  const structs = ctx.imported?.of(library.text, listed) ?? ok(new Map<string, StructType>());
  return structs.andThen((found): Step<Body> => {
    // A reserved word is refused after the types are read, so that an interface that takes one says why.
    const reserved = names.findIndex((name) => RESERVED.has(name.text));
    if (reserved !== -1) return unlisted(ctx, words[reserved]);

    const imports = new Map(ctx.imports);
    const types = new Map(ctx.types);
    for (const name of names) {
      const struct = found.get(name.text);
      if (struct !== undefined) {
        // A block may import a type again that a block around it imported.
        const earlier = types.get(name.text);
        if (earlier !== undefined && earlier !== struct) return badImport(ctx, `"${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is imported as a type, but the name is already declared`, "a name names one struct or alias in scope, and this name already does.");

        types.set(name.text, struct);
        continue;
      }

      if (imports.has(name.text)) return importedTwice(ctx, name);
      if (!declaredAfter(ctx, at + 5, name.text)) return badImport(ctx, `"${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is imported with no extern fn that gives its signature`, "a native function has no Tuff types, so its extern fn must follow the import in the same block. A name that needs none is one of an exported interface of the library.");

      imports.set(name.text, library.text);
    }

    return parseBody({ ...ctx, imports, types }, opener, at + 5, statements);
  });
}

/** The error for a part of an import's list that is not the word extern and a name. */
function unlisted<T>(ctx: Context, word: Token | undefined): Step<T> {
  return badImport(ctx, `${describe(ctx.source, word)}, where "extern" and a name are required in an import`, "an import lists each native name after the word extern, and this part of the list is not one.");
}

function importedTwice<T>(ctx: Context, name: IdentifierToken): Step<T> {
  return badImport(ctx, `"${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is imported twice`, "a name stands for one function or type of one library.");
}

const PASSABLE_FIX = "use only those types in the parameters and the return type, write &Str and &[&Str] only as parameters, and write text results as &global Str; a reference, a function held in a struct or array, or the struct of a fn cannot cross to the host.";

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
 * host function NAME, which interpretTuff is given, with the parameters. The "extern" is at pos. An extern type is read here too.
 */
export function parseExtern(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  if (isWord(ctx.tokens[pos + 1], "type")) return parseExternType(ctx, opener, pos, statements, parseBody);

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

  return (opensTypeParams(ctx, pos + 3) ? parseBoundedTypeParams(ctx, pos + 4, { names: [], bounds: [] }) : parsed({ names: [], bounds: [] }, pos + 3)).andThen((generic) => {
    const { names: typeParams, bounds: typeBounds } = generic.node;
    const signature = withTypeParams(ctx, typeParams, typeBounds);
    const openAt = generic.next;

    const open = ctx.tokens[openAt];
    if (open?.kind !== TokenKind.OpenParen) {
      return err(malformed(ctx.source, `${describe(ctx.source, open)}, where "(" is required after the name of an extern fn`, "an extern fn's parameters are a parenthesized list, and the token after the name is not an opening parenthesis.", `write the parameters in parentheses, such as extern fn ${name.text}() : I32;.`));
    }

    const params = parseParams(signature, openAt + 1, false);
    return params.andThen((paramsValue) => {
      if (paramsValue.node.some((param) => param.out === true)) {
        return err(malformed(ctx.source, `"out" is written before a parameter of the extern fn "${name.text}"`, "out makes a parameter a field of the struct its fn returns, and an extern fn returns what its host gives.", `remove "out", such as extern fn ${name.text}(x : I32) : I32;.`));
      }

      const colon = ctx.tokens[paramsValue.next];
      if (colon?.kind !== TokenKind.Colon) {
        return err(malformed(ctx.source, `${describe(ctx.source, colon)}, where ":" and the return type are required after the parameters of an extern fn`, "an extern fn states its return type after its parameters, and the colon is missing.", `write the return type after a colon, such as extern fn ${name.text}() : I32;.`));
      }

      const globalResult = globalTextType(signature, paramsValue.next + 1);
      return (globalResult ?? voidResult(signature, paramsValue.next + 1) ?? parseType(signature, paramsValue.next + 1)).andThen((returned) => {
        if (globalResult === undefined && hostText(returned.node)) {
          return err(malformed(ctx.source, `an extern fn of "${echoInput(name.text)}" returns text, which a host can return only as &global Str, in the declaration at ${locate(ctx.source, name.index)}`, "text that a host returns lives for the whole run, so its type says so with the keyword global, and a plain &Str would promise a lifetime that the host does not give.", `write the return type as &global Str, such as extern fn ${echoInput(name.text)}() : &global Str;.`));
        }

        const failing = paramsValue.node.flatMap((param) => {
          const part = hostText(param.type) || hostTextList(param.type) ? undefined : refusedPart(param.type, true);
          return part === undefined ? [] : [{ name: param.name, part }];
        })[0];
        if (failing !== undefined) {
          return err(malformed(ctx.source, `the parameter "${echoInput(failing.name)}" of the extern fn "${echoInput(name.text)}" has the type ${failing.part}, which is a type that a host cannot pass, in the declaration at ${locate(ctx.source, name.index)}`, PASSABLE_WHY, PASSABLE_FIX));
        }

        const returnedPart = globalResult === undefined ? refusedPart(returned.node, true) : undefined;
        if (returnedPart !== undefined) {
          return err(malformed(ctx.source, `the extern fn "${echoInput(name.text)}" returns ${returnedPart}, which is a type that a host cannot pass, in the declaration at ${locate(ctx.source, name.index)}`, PASSABLE_WHY, PASSABLE_FIX));
        }

        const semi = ctx.tokens[returned.next];
        if (semi?.kind !== TokenKind.Semicolon) {
          return err(malformed(ctx.source, `${describe(ctx.source, semi)}, where ";" is required after an extern fn`, "an extern fn has no body, so its declaration ends with a semicolon.", `end the declaration with a semicolon, such as extern fn ${name.text}() : I32;.`));
        }

        const texts = paramsValue.node.filter((param) => hostText(param.type)).map((param) => param.name);
        const lists = paramsValue.node.filter((param) => hostTextList(param.type)).map((param) => param.name);
        const body: Expr = { kind: ExprKind.Host, name: library === undefined ? name.text : `${library}${PATH_SEPARATOR}${name.text}`, params: paramsValue.node.map((param) => param.name), paramTypes: paramsValue.node.map((param) => param.type), texts, lists, global: globalResult !== undefined, returnType: returned.node };
        const fn: Statement = { kind: StatementKind.Fn, name: name.text, typeParams, typeBounds, params: paramsValue.node, returnType: returned.node, body };

        return parseBody(ctx, opener, returned.next + 1, [...statements, fn]);
      });
    });
  });
}

/** Whether the "<" of a type parameter list is at pos. */
function opensTypeParams(ctx: Context, pos: number): boolean {
  const token = ctx.tokens[pos];
  return token?.kind === TokenKind.Operator && token.op === Operator.Less;
}

/**
 * Parses "extern type NAME ;" or "extern type NAME<T, ...> ;" and then the rest of the sequence. The type is a struct that only a
 * host builds: it has no fields, so it moves like any struct, and it leaves no statement behind. The "extern" is at pos.
 */
function parseExternType(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const name = ctx.tokens[pos + 2];
  const fix = "write the declaration as extern type Name; or extern type Name<T>;, with a name that is not used yet.";
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return err(malformed(ctx.source, `${describe(ctx.source, name)}, where a name is required after "extern type"`, "an extern type is declared by a plain name, and the token after type is not one.", fix));
  }
  if (ctx.types.has(name.text) || ctx.modules.has(name.text)) {
    return err(malformed(ctx.source, `the name "${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is already declared`, "a name names one type or module in scope, and this name already does.", fix));
  }

  const params = opensTypeParams(ctx, pos + 3) ? parseTypeParams(ctx, pos + 4, []) : parsed<readonly string[]>([], pos + 3);
  return params.andThen((paramsValue) => {
    const semi = ctx.tokens[paramsValue.next];
    if (semi?.kind !== TokenKind.Semicolon) {
      return err(malformed(ctx.source, `${describe(ctx.source, semi)}, where ";" is required after an extern type`, "an extern type has no fields, so its declaration ends with a semicolon.", fix));
    }

    const type: StructType = { kind: TypeKind.Struct, name: name.text, id: name.index, params: paramsValue.node, args: [], fields: [], opaque: true };
    return parseBody({ ...ctx, types: new Map(ctx.types).set(name.text, type) }, opener, paramsValue.next + 1, statements);
  });
}
