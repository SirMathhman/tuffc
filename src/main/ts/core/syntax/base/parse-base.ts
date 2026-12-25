import { locate } from "../../diagnostics/locate.ts";
import type { Contract, StructType } from "./ast.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { Operator, TokenKind, type IdentifierToken, type PathToken, type Token } from "./tokenize.ts";
import { PATH_SEPARATOR, Suffix } from "../nodes/ast-kinds.ts";
import { ExprKind, TypeKind, type CallExpr, type Expr, type LambdaParam, type Statement, type TypeExpr } from "./ast.ts";

/** One function that a source imports from a native library. */
export interface NativeImport {
  readonly name: string;
  readonly library: string;
}

/** The call that an await statement waits for, and the parameter that binds its value, if it binds one. */
export interface Awaited {
  /** The token position of the await word. */
  readonly word: number;
  readonly call: CallExpr;
  readonly param: LambdaParam | undefined;
}

/** The types that the body of one module declares out, which the parser adds to as it reads them. */
export interface ModuleTypes {
  /** The "{" of the module's body: only a declaration directly in that block is exported. */
  readonly opener: Token;
  readonly types: Map<string, TypeExpr>;
  readonly aliasParams: Map<string, readonly string[]>;
}

/**
 * The tokens and source that every grammar rule reads from. parseBlock parses
 * a braced block at a position. It is passed in because expressions and blocks
 * are mutually recursive, so the two parsers live in different files.
 */
export interface Context {
  readonly source: string;
  readonly tokens: readonly Token[];
  readonly parseBlock: (ctx: Context, pos: number) => Step<Expr>;
  /**
   * The type names declared so far in this block and the blocks around it: each struct, and each
   * alias, mapped to the type it names. A struct maps to itself, and an alias to the type it stands for.
   */
  readonly types: ReadonlyMap<string, TypeExpr>;
  /** The type parameters of each generic alias in scope, by its name. An alias not listed here takes none. */
  readonly aliasParams: ReadonlyMap<string, readonly string[]>;
  /** The paths, such as Foo::get, of the out members of the namespaces declared so far. */
  readonly paths: ReadonlySet<string>;
  /** The names of the namespaces declared so far. */
  readonly namespaces: ReadonlySet<string>;
  /** The struct of the enclosing fn without a return type, while its body is read: its name is a type inside the body. */
  readonly enclosing?: StructType;
  /** Set while a call argument is read, so a bare "_" argument inside it passes to the outer one. */
  readonly inArgument?: boolean;
  /** The contracts declared in the block and the blocks around it, by name. */
  readonly contracts?: ReadonlyMap<string, Contract>;
  /** The token index of the body's "{" of a fn that returns Void, whose block may end in no expression. */
  readonly voidBody?: number;
  /** The name of the struct whose fields are being read, which none of them can name. */
  readonly declaringStruct?: string;
  /** The position of the "{" of the body of the fn being read, whose final statement may be a return. */
  readonly returnBody?: number;
  /** The token position of each "{" that opens the whole body of a closure, which the parser adds to as it reads closures. */
  readonly closureBodies: Set<number>;
  /** Each await statement read so far, with its call and the parameter its value is bound to. */
  readonly awaits: Map<Statement, Awaited>;
  /** The token position of the "{" that opens the body of the async fn being read, whose own statements may await. */
  readonly asyncBlock?: number;
  /**
   * Each ".await" read that no statement has taken yet: the value it follows, by the token position of its ".". One left when its
   * async body or the program ends is misplaced.
   */
  readonly suffixAwaits: Map<number, Expr>;
  /** The name of the async fn whose body is being read, outside the fns and closures inside it. */
  readonly asyncName?: string;
  /** Set while the body of a module is read: an out fn with no receiver then takes &mut NAME.this, where NAME is the module. */
  readonly moduleBody?: boolean;
  /** The types that the body of the module being read exports, which the parser adds to. */
  readonly moduleTypes?: ModuleTypes;
  /**
   * Set for a module set, where every extern fn must be imported: each extern fn read is added to it with its library.
   */
  readonly required?: NativeImport[];
  /** Set to receive the types that each top-level module declares, by the module's name, as the parser reads it. */
  readonly exported?: Map<string, ModuleTypes>;
  /** The path of the namespace whose declarations are read, such as lib::inner, or undefined at the top level. */
  readonly namespacePath?: string;
  /** The types that the native libraries give, for a module set. */
  readonly imported?: ImportedTypes;
  /** The native library that each imported name comes from, by the name. */
  readonly imports?: ReadonlyMap<string, string>;
  /** The names of the modules declared so far, each the one value of its module. */
  readonly modules: ReadonlySet<string>;
  /** The paths, such as Point::manhattan, of the receiver-less out fns of the struct-fns declared so far, each a function value. */
  readonly methodPaths?: ReadonlySet<string>;
  /** The paths of the out fns that change their struct. Such a method is called on a value, and has no path to read as one. */
  readonly mutatingPaths?: ReadonlySet<string>;
}

/** The types that native libraries give a program that imports them. */
export interface ImportedTypes {
  /** The structs of the names that are interfaces of the library, or why one of them cannot be a struct. */
  of(library: string, names: readonly string[]): Result<ReadonlyMap<string, StructType>, InterpretTuffError>;
}

/**
 * The error for a declaration or assignment that reuses a module's name, or a use of a module's name as a value. A module is one
 * value held by its name, so the name cannot be declared or assigned again, and the value cannot be copied, moved, or called.
 */
export function moduleName(ctx: Context, cause: string): InterpretTuffError {
  return malformed(
    ctx.source,
    cause,
    "a module is one value, which its name holds for the whole program, so a second declaration, an assignment, or a copy would give another one.",
    `read the module through its members, such as M.field or M.method(...), or take a reference with &M, and use another name for any new value.`,
  );
}

/** A parsed node and the position of the first token after it. */
export interface Parsed<T> {
  readonly node: T;
  readonly next: number;
}

export type Step<T> = Result<Parsed<T>, InterpretTuffError>;

const DEFAULT_FIX = `write numbers, true, false, or names separated by + - * / && || == != < > <= >=, with a value on each side of every one of these operators and after every !, and balance any parentheses or braces.`;

/** Builds a malformed-expression error. The fix defaults to the general rule. */
export function malformed(
  source: string,
  cause: string,
  why: string,
  fix: string = DEFAULT_FIX,
): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.parse,
    echoInput(source),
    cause,
    why,
    fix,
  );
}

/** Describes the token at a position for a message. */
/**
 * Where the token at position pos starts, for a message. A token position is not a character index, so a message must place a token
 * by this and not by its index. Past the last token, the place is the end of the input.
 */
export function locateToken(ctx: Context, pos: number): string {
  return locate(ctx.source, ctx.tokens[pos]?.index ?? ctx.source.length);
}

export function describe(source: string, token: Token | undefined): string {
  if (token === undefined) return `input ends at ${locate(source, source.length)}`;

  // A name or a number is shown whole. Any other token is shown by the character it starts with.
  const found = token.kind === TokenKind.Identifier || token.kind === TokenKind.Path || token.kind === TokenKind.Number ? echoInput(token.text) : source.charAt(token.index);

  return `found ${JSON.stringify(found)} at ${locate(source, token.index)}`;
}

export function parsed<T>(node: T, next: number): Step<T> {
  return ok({ node, next });
}

/** The position of the "}" that closes the "{" at pos, or undefined when no "{" is there or nothing closes it. */
export function closingBrace(tokens: readonly Token[], pos: number): number | undefined {
  if (tokens[pos]?.kind !== TokenKind.OpenBrace) return undefined;

  let depth = 0;
  for (let at = pos; at < tokens.length; at += 1) {
    const kind = tokens[at]?.kind;
    if (kind === TokenKind.OpenBrace) depth += 1;
    if (kind === TokenKind.CloseBrace) depth -= 1;
    if (depth === 0) return at;
  }

  return undefined;
}

/** Where await may stand, which each misuse of it is told. */
const AWAIT_PLACE = `write it as a statement of an async fn's own braced body, either let x = f().await; or f().await;`;

/** The error for an await that stands anywhere but as a statement of an async fn's body. pos is the await word. */
export function misplacedAwait<T>(ctx: Context, pos: number): Step<T> {
  return err(
    malformed(
      ctx.source,
      `"await" at ${locateToken(ctx, pos)} is not a statement of an async fn's body`,
      "await runs the rest of the body later, as a closure, which only a statement of the body itself can be split at.",
      AWAIT_PLACE,
    ),
  );
}

function wordAt(ctx: Context, pos: number): string | undefined {
  const token = ctx.tokens[pos];
  return token?.kind === TokenKind.Identifier ? token.text : undefined;
}

/** Whether a name or a path follows the await word at pos, as in "await f()", where the call comes before ".await". */
export function opensPrefixAwait(ctx: Context, pos: number): boolean {
  const next = ctx.tokens[pos + 1]?.kind;
  return wordAt(ctx, pos) === "await" && (next === TokenKind.Identifier || next === TokenKind.Path);
}

/** The error for "await" written before what it waits for. */
export function prefixAwait<T>(ctx: Context, pos: number): Step<T> {
  return err(malformed(ctx.source, `"await" at ${locateToken(ctx, pos)} is written before the call it waits for`, "await is written after the call, as a suffix.", AWAIT_PLACE));
}

/** Whether ".await" starts at pos. */
export function opensAwaitSuffix(ctx: Context, pos: number): boolean {
  return ctx.tokens[pos]?.kind === TokenKind.Dot && wordAt(ctx, pos + 1) === "await";
}

/** The error for "await" used as the name of a member, which only token may name. The member could never be read. */
export function memberNameProblem(ctx: Context, token: Token | undefined, name: string | undefined = token?.kind === TokenKind.Identifier ? token.text : undefined, noun = "member"): InterpretTuffError | undefined {
  if (name !== "await") return undefined;

  return malformed(
    ctx.source,
    `the ${noun} "await" is declared at ${locate(ctx.source, token?.index ?? ctx.source.length)}`,
    ".await after a value waits for it, so a field or method of that name could never be read.",
    "give it another name, such as value.",
  );
}

/** The Void result written at pos, if any. Void is a word of a result, not a type name, so parseType does not read it. */
export function voidResult(ctx: Context, pos: number): Step<TypeExpr> | undefined {
  const word = ctx.tokens[pos];
  return word?.kind === TokenKind.Identifier && word.text === "Void" ? parsed<TypeExpr>({ kind: TypeKind.Void }, pos + 1) : undefined;
}

export function fail<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why));
}

/**
 * The type a name stands for, for a name that takes no type arguments. A generic alias keeps its
 * parameters in its body, so it gives undefined here and is read through aliasParams instead.
 */
export function plainType(ctx: Context, name: string): TypeExpr | undefined {
  return ctx.aliasParams.has(name) ? undefined : ctx.types.get(name);
}

/** Whether a name in scope is a type alias, generic or not. A struct names itself, so it is not an alias. */
export function isAlias(ctx: Context, name: string): boolean {
  if (ctx.aliasParams.has(name)) return true;

  const declared = ctx.types.get(name);

  // A struct reached by a path, such as Foo::Point, names itself by the last part of the path.
  return declared !== undefined && !(declared.kind === TypeKind.Struct && declared.name === name.split(PATH_SEPARATOR).at(-1));
}

/** The words that are keywords or type names, which cannot be read as a value or bound as a name. */
export const RESERVED = new Set([
  "let",
  "this",
  "mut",
  "true",
  "false",
  "if",
  "yield",
  "break",
  "continue",
  "_",
  "return",
  "else",
  "while",
  "for",
  "in",
  "fn",
  "is",
  "match",
  "case",
  "Bool",
  "Char",
  "Str",
  "struct",
  "type",
  ...Object.values(Suffix),
]);

/** Whether a token can name a type or a function where one is used: a name, or a path into a namespace. */
export function isNameToken(token: Token | undefined): token is IdentifierToken | PathToken {
  return token?.kind === TokenKind.Identifier || token?.kind === TokenKind.Path;
}

/** Counts the consecutive * tokens that start at pos. */
export function countStars(ctx: Context, pos: number): number {
  let count = 0;
  let token = ctx.tokens[pos + count];
  while (token?.kind === TokenKind.Operator && token.op === Operator.Times) {
    count++;
    token = ctx.tokens[pos + count];
  }

  return count;
}

/** Builds a block node, or the bare expression when there are no statements. */
export function blockNode(
  statements: readonly Statement[],
  result: Expr,
): Expr {
  return statements.length === 0
    ? result
    : { kind: ExprKind.Block, statements, result };
}

/** Whether a word may name a field. "_" is reserved as a name, but a field is only reached through its struct, so it may be one. */
export function isFieldName(word: string): boolean {
  return word === "_" || !RESERVED.has(word);
}

/** The error for a parameter named at index as a module in scope, or undefined when no module has its name. */
export function moduleParam(ctx: Context, name: string, index: number): InterpretTuffError | undefined {
  if (!ctx.modules.has(name)) return undefined;

  return moduleName(ctx, `"${echoInput(name)}" at ${locate(ctx.source, index)} is a module, so a parameter cannot take its name`);
}
