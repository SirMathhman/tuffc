import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { Operator, TokenKind, type Token } from "./tokenize.ts";
import type { Expr, TypeExpr } from "./ast.ts";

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
export function describe(source: string, token: Token | undefined): string {
  if (token === undefined) return `input ends at index ${source.length}`;

  return `found ${JSON.stringify(source.charAt(token.index))} at index ${token.index}`;
}

export function parsed<T>(node: T, next: number): Step<T> {
  return ok({ node, next });
}

export function fail<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why));
}
