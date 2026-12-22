import { PATH_SEPARATOR } from "./ast-kinds.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";

/** The binary operators. Each member's value is the operator's text. */
export enum Operator {
  Plus = "+",
  Minus = "-",
  Times = "*",
  Divide = "/",
  And = "&&",
  Or = "||",
  Equal = "==",
  NotEqual = "!=",
  Less = "<",
  Greater = ">",
  LessEqual = "<=",
  GreaterEqual = ">=",
}

/** The kind of each token. Each member's value is the kind's name. */
export enum TokenKind {
  Number = "number",
  Identifier = "identifier",
  /** Names joined by "::", such as Foo::get. No declaration takes one. */
  Path = "path",
  Operator = "operator",
  Equals = "equals",
  FatArrow = "fat-arrow",
  Colon = "colon",
  Semicolon = "semicolon",
  OpenParen = "open-paren",
  CloseParen = "close-paren",
  OpenBrace = "open-brace",
  CloseBrace = "close-brace",
  OpenBracket = "open-bracket",
  CloseBracket = "close-bracket",
  Comma = "comma",
  Dot = "dot",
  Ampersand = "ampersand",
  Not = "not",
  Pipe = "pipe",
  CompoundAssign = "compound-assign",
}

export interface NumberToken {
  readonly kind: TokenKind.Number;
  readonly text: string;
  readonly index: number;
}

export interface IdentifierToken {
  readonly kind: TokenKind.Identifier;
  readonly text: string;
  readonly index: number;
}

export interface PathToken {
  readonly kind: TokenKind.Path;
  readonly text: string;
  readonly index: number;
}

export interface OperatorToken {
  readonly kind: TokenKind.Operator;
  readonly op: Operator;
  readonly index: number;
}

export interface PunctuationToken {
  readonly kind:
    | TokenKind.Equals
    | TokenKind.FatArrow
    | TokenKind.Colon
    | TokenKind.Semicolon
    | TokenKind.OpenParen
    | TokenKind.CloseParen
    | TokenKind.OpenBrace
    | TokenKind.CloseBrace
    | TokenKind.OpenBracket
    | TokenKind.CloseBracket
    | TokenKind.Comma
    | TokenKind.Dot
    | TokenKind.Ampersand
    | TokenKind.Not
    | TokenKind.Pipe;
  readonly index: number;
}

/** An arithmetic operator followed by "=", as in x += 2. The op is the operator before the "=". */
export interface CompoundAssignToken {
  readonly kind: TokenKind.CompoundAssign;
  readonly op: Operator;
  readonly index: number;
}

export type Token =
  NumberToken | IdentifierToken | PathToken | OperatorToken | PunctuationToken | CompoundAssignToken;

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}

/**
 * The suffixes that make a number literal a sized integer, such as 100U8. The same list is
 * mapped to types in operate.ts.
 */
export const NUMBER_SUFFIXES: readonly string[] = ["U8", "U16", "U32", "U64", "I8", "I16", "I32", "I64", "USize", "ISize"];

/** The length of a number suffix that starts at at and is not followed by a letter or digit, or 0 when there is none. */
function suffixLength(source: string, at: number): number {
  const suffix = NUMBER_SUFFIXES.find((candidate) => source.startsWith(candidate, at));
  if (suffix === undefined) return 0;

  const after = source.charAt(at + suffix.length);
  return isLetter(after) || isDigit(after) ? 0 : suffix.length;
}

function isLetter(c: string): boolean {
  return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
}

/** Every operator. Longer ones come first, so "<=" is not read as "<". */
const OPERATORS: readonly Operator[] = [
  Operator.And,
  Operator.Or,
  Operator.Equal,
  Operator.NotEqual,
  Operator.LessEqual,
  Operator.GreaterEqual,
  Operator.Plus,
  Operator.Minus,
  Operator.Times,
  Operator.Divide,
  Operator.Less,
  Operator.Greater,
];

/** The arithmetic operators that take a "=" to form a compound assignment. */
const COMPOUND_OPERATORS: readonly Operator[] = [
  Operator.Plus,
  Operator.Minus,
  Operator.Times,
  Operator.Divide,
];

/** The compound assignment operator whose text, plus "=", starts at index, if any. */
function compoundAt(source: string, index: number): Operator | undefined {
  return COMPOUND_OPERATORS.find((op) => source.startsWith(`${op}=`, index));
}

/** The operator whose text starts at index, if any. */
function operatorAt(source: string, index: number): Operator | undefined {
  return OPERATORS.find((op) => source.startsWith(op, index));
}

/** The index after the letters and digits that start at at. */
function wordEnd(source: string, at: number): number {
  let i = at;
  while (i < source.length && (isLetter(source.charAt(i)) || isDigit(source.charAt(i)))) i++;

  return i;
}

/** Splits source text into tokens. Spaces and tabs separate tokens and are dropped. */
export function tokenize(source: string): Result<Token[], InterpretTuffError> {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source.charAt(i);
    const op = operatorAt(source, i);
    const compound = compoundAt(source, i);
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
    } else if (isDigit(c)) {
      const start = i;
      while (i < source.length && isDigit(source.charAt(i))) i++;

      i += suffixLength(source, i);

      tokens.push({
        kind: TokenKind.Number,
        text: source.slice(start, i),
        index: start,
      });
    } else if (isLetter(c)) {
      const start = i;
      i = wordEnd(source, i);
      let kind: TokenKind.Identifier | TokenKind.Path = TokenKind.Identifier;
      while (source.startsWith(PATH_SEPARATOR, i) && isLetter(source.charAt(i + 2))) {
        i = wordEnd(source, i + 2);
        kind = TokenKind.Path;
      }

      tokens.push({ kind, text: source.slice(start, i), index: start });
    } else if (compound !== undefined) {
      tokens.push({ kind: TokenKind.CompoundAssign, op: compound, index: i });
      i += compound.length + 1;
    } else if (op !== undefined) {
      tokens.push({ kind: TokenKind.Operator, op, index: i });
      i += op.length;
    } else if (c === "|") {
      tokens.push({ kind: TokenKind.Pipe, index: i });
      i++;
    } else if (c === "!") {
      tokens.push({ kind: TokenKind.Not, index: i });
      i++;
    } else if (source.startsWith("=>", i)) {
      tokens.push({ kind: TokenKind.FatArrow, index: i });
      i += 2;
    } else if (c === "=") {
      tokens.push({ kind: TokenKind.Equals, index: i });
      i++;
    } else if (c === ";") {
      tokens.push({ kind: TokenKind.Semicolon, index: i });
      i++;
    } else if (c === ":") {
      tokens.push({ kind: TokenKind.Colon, index: i });
      i++;
    } else if (c === "(") {
      tokens.push({ kind: TokenKind.OpenParen, index: i });
      i++;
    } else if (c === ")") {
      tokens.push({ kind: TokenKind.CloseParen, index: i });
      i++;
    } else if (c === "{") {
      tokens.push({ kind: TokenKind.OpenBrace, index: i });
      i++;
    } else if (c === "&") {
      tokens.push({ kind: TokenKind.Ampersand, index: i });
      i++;
    } else if (c === "}") {
      tokens.push({ kind: TokenKind.CloseBrace, index: i });
      i++;
    } else if (c === "[") {
      tokens.push({ kind: TokenKind.OpenBracket, index: i });
      i++;
    } else if (c === "]") {
      tokens.push({ kind: TokenKind.CloseBracket, index: i });
      i++;
    } else if (c === ",") {
      tokens.push({ kind: TokenKind.Comma, index: i });
      i++;
    } else if (c === "." && isLetter(source.charAt(i + 1))) {
      tokens.push({ kind: TokenKind.Dot, index: i });
      i++;
    } else {
      return err(
        interpretError(
          InterpretTuffReason.UnknownCharacter,
          FILES.tokenize,
          echoInput(source),
          `found ${JSON.stringify(c)} at index ${i}, which is not a digit, letter, operator, "!", "=", ":", ";", ",", "&", parenthesis, bracket, brace, or space`,
          "the tokenizer reads only the characters of the language, and this character is not one of them.",
          `use only digits 0-9, letters, the operators + - * / && || ! == != < > <= >=, "=", ";", ",", "&", parentheses, brackets, braces, and spaces.`,
        ),
      );
    }
  }

  return ok(tokens);
}
