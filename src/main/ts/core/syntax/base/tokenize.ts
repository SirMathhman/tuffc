import { locate } from "../../diagnostics/locate.ts";
import { PATH_SEPARATOR, Suffix } from "../nodes/ast-kinds.ts";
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
  /** A quoted character, such as 'a'. */
  Char = "char",
  /** A quoted string, such as "hi". */
  Text = "text",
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
  /** ".." between the ends of a range, such as a[1..3]. */
  DotDot = "dot-dot",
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

export interface CharToken {
  readonly kind: TokenKind.Char;
  /** The byte of the character. */
  readonly value: bigint;
  readonly index: number;
}

export interface TextToken {
  readonly kind: TokenKind.Text;
  /** The UTF-8 bytes of the text. */
  readonly bytes: readonly bigint[];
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

/** The kinds of the tokens that are punctuation, which hold nothing but their place. */
export type PunctuationKind =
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
  | TokenKind.Dot | TokenKind.DotDot
  | TokenKind.Ampersand
  | TokenKind.Not
  | TokenKind.Pipe;

export interface PunctuationToken {
  readonly kind: PunctuationKind;
  readonly index: number;
}

/** An arithmetic operator followed by "=", as in x += 2. The op is the operator before the "=". */
export interface CompoundAssignToken {
  readonly kind: TokenKind.CompoundAssign;
  readonly op: Operator;
  readonly index: number;
}

export type Token =
  NumberToken | CharToken | TextToken | IdentifierToken | PathToken | OperatorToken | PunctuationToken | CompoundAssignToken;

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}

/** The suffixes that make a number literal a sized integer, such as 100U8, from the one list in ast-kinds.ts. */
export const NUMBER_SUFFIXES: readonly string[] = Object.values(Suffix);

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

/** The characters that an operator starts with, so that the operators are tried only where one can start. */
const OPERATOR_STARTS: ReadonlySet<string> = new Set(OPERATORS.map((op) => op.charAt(0)));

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

/** The kinds of token that a type argument list holds, besides its angle brackets. */
const TYPE_LIST_KINDS: ReadonlySet<TokenKind> = new Set([
  TokenKind.Identifier,
  TokenKind.Path,
  TokenKind.Number,
  TokenKind.Comma,
  TokenKind.Colon,
  TokenKind.Semicolon,
  TokenKind.Ampersand,
  TokenKind.Pipe,
  TokenKind.FatArrow,
  TokenKind.OpenParen,
  TokenKind.CloseParen,
  TokenKind.OpenBracket,
  TokenKind.CloseBracket,
]);

/** Whether the name of a type list at at is declared by "type", or written as the type after ":", such as : &mut S<I32>. */
function namesType(tokens: readonly Token[], at: number): boolean {
  const token = tokens[at];
  if (token?.kind === TokenKind.Colon) return true;
  if (token?.kind === TokenKind.Ampersand) return namesType(tokens, at - 1);
  if (token?.kind !== TokenKind.Identifier) return false;

  return token.text === "type" || (token.text === "mut" && namesType(tokens, at - 1));
}

/**
 * Whether a ">=" after these tokens is the ">" that closes a type list and then the "=" of a declaration, as in
 * type O<T>=S<T>; or let x : S<I32>=s;.
 */
function closesTypeList(tokens: readonly Token[]): boolean {
  let depth = 1;
  for (let at = tokens.length - 1; at > 1; at--) {
    const token = tokens[at];
    if (token === undefined) return false;

    if (token.kind === TokenKind.Operator && token.op === Operator.Greater) depth++;
    else if (token.kind === TokenKind.Operator && token.op === Operator.Less) {
      depth--;
      if (depth === 0) return tokens[at - 1]?.kind === TokenKind.Identifier && namesType(tokens, at - 2);
    } else if (!TYPE_LIST_KINDS.has(token.kind)) return false;
  }

  return false;
}

/** The index after the blank at i: a space, or a line comment, which runs to the end of its line. */
function skipBlank(source: string, i: number): number {
  if (!source.startsWith("//", i)) return i + 1;

  let end = i;
  while (end < source.length && source.charAt(end) !== "\n") end++;

  return end;
}

/** The error for a block comment that opens at start and is never closed. */
function commentError(source: string, start: number): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.tokenize,
    echoInput(source),
    `the block comment that opens at ${locate(source, start)} is never closed`,
    "a block comment runs to the first */ after its /*, and there is none after this one.",
    "add */ after the comment, or remove the /* that opens it.",
  );
}

/** The characters that a "\\" escape in quotes stands for. */
const ESCAPES: ReadonlyMap<string, string> = new Map([["n", "\n"], ["t", "\t"], ["r", "\r"], ["0", "\0"], ["\\", "\\"], ["'", "'"], ['"', '"']]);

/** The bytes between a quote and the next one like it, and the index after that. */
interface Quoted {
  readonly bytes: readonly bigint[];
  readonly next: number;
}

function quoteError(source: string, start: number, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.MalformedExpression, FILES.tokenize, echoInput(source), `${cause}, in the quotes at ${locate(source, start)}`, why, fix);
}

/** Reads a quoted string or character whose opening quote is at start. A line may not end inside the quotes. */
function quoted(source: string, start: number): Result<Quoted, InterpretTuffError> {
  const quote = source.charAt(start);
  let text = "";
  let i = start + 1;
  while (i < source.length && source.charAt(i) !== quote && source.charAt(i) !== "\n" && source.charAt(i) !== "\r") {
    const escaped = source.charAt(i) === "\\" ? ESCAPES.get(source.charAt(i + 1)) : undefined;
    if (source.charAt(i) === "\\" && escaped === undefined) {
      return err(quoteError(source, start, `${JSON.stringify(source.slice(i, i + 2))} is not an escape`, "a \\ starts an escape, and only a few characters may follow it.", `use one of \\n \\t \\r \\0 \\\\ \\' \\", or write \\\\ for a backslash.`));
    }

    text += escaped ?? source.charAt(i);
    i += escaped === undefined ? 1 : 2;
  }
  if (source.charAt(i) !== quote) return err(quoteError(source, start, "the closing quote is missing", "text in quotes ends with the same quote on the same line.", `add ${quote} before the end of the line, or write \\n for a line break.`));

  return ok({ bytes: [...new TextEncoder().encode(text)].map((byte) => BigInt(byte)), next: i + 1 });
}

/** The token of the quoted text at start, and the index after it. */
function quotedToken(source: string, start: number): Result<readonly [CharToken | TextToken, number], InterpretTuffError> {
  return quoted(source, start).andThen(({ bytes, next }): Result<readonly [CharToken | TextToken, number], InterpretTuffError> => {
    if (source.charAt(start) === '"') return ok([{ kind: TokenKind.Text, bytes, index: start }, next]);

    const [value] = bytes;
    if (value === undefined || bytes.length !== 1) {
      return err(quoteError(source, start, `a character literal holds ${bytes.length} bytes, where one is required`, "a Char is one byte of UTF-8, and this is none or several, as a letter outside ASCII is.", `write one ASCII character, such as 'a', or write text in double quotes, such as "ab".`));
    }

    return ok([{ kind: TokenKind.Char, value, index: start }, next]);
  });
}

/** The tokens of one character, read where no longer token starts. */
const PUNCTUATION: ReadonlyMap<string, PunctuationKind> = new Map<string, PunctuationKind>([
  ["|", TokenKind.Pipe],
  ["!", TokenKind.Not],
  ["=", TokenKind.Equals],
  [";", TokenKind.Semicolon],
  [":", TokenKind.Colon],
  ["(", TokenKind.OpenParen],
  [")", TokenKind.CloseParen],
  ["{", TokenKind.OpenBrace],
  ["}", TokenKind.CloseBrace],
  ["&", TokenKind.Ampersand],
  ["[", TokenKind.OpenBracket],
  ["]", TokenKind.CloseBracket],
  [",", TokenKind.Comma],
]);

/** Splits source text into tokens. Spaces and tabs separate tokens and are dropped. */
export function tokenize(source: string): Result<Token[], InterpretTuffError> {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source.charAt(i);
    const starts = OPERATOR_STARTS.has(c);
    const op = starts ? operatorAt(source, i) : undefined;
    const compound = starts ? compoundAt(source, i) : undefined;
    const punctuation = PUNCTUATION.get(c);
    if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) return err(commentError(source, i));

      i = end + 2;
    } else if (c === " " || c === "\t" || c === "\n" || c === "\r" || source.startsWith("//", i)) {
      i = skipBlank(source, i);
    } else if (c === '"' || c === "'") {
      const failed = quotedToken(source, i).match(([token, next]) => {
        tokens.push(token);
        i = next;
        return undefined;
      }, (error) => error);
      if (failed !== undefined) return err(failed);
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
      if (op === Operator.GreaterEqual && closesTypeList(tokens)) {
        tokens.push({ kind: TokenKind.Operator, op: Operator.Greater, index: i }, { kind: TokenKind.Equals, index: i + 1 });
      } else tokens.push({ kind: TokenKind.Operator, op, index: i });

      i += op.length;
    } else if (source.startsWith("=>", i)) {
      tokens.push({ kind: TokenKind.FatArrow, index: i });
      i += 2;
    } else if (punctuation !== undefined) {
      tokens.push({ kind: punctuation, index: i });
      i++;
    } else if (c === "." && (source.charAt(i + 1) === "." || isLetter(source.charAt(i + 1)))) {
      tokens.push({ kind: source.charAt(i + 1) === "." ? TokenKind.DotDot : TokenKind.Dot, index: i });
      i += source.charAt(i + 1) === "." ? 2 : 1;
    } else {
      return err(
        interpretError(
          InterpretTuffReason.UnknownCharacter,
          FILES.tokenize,
          echoInput(source),
          `found ${JSON.stringify(c)} at ${locate(source, i)}, which is not a digit, letter, operator, "!", "=", ":", ";", ",", "&", parenthesis, bracket, brace, or space`,
          "the tokenizer reads only the characters of the language, and this character is not one of them.",
          `use only digits 0-9, letters, the operators + - * / && || ! == != < > <= >=, "=", ";", ",", "&", parentheses, brackets, braces, and spaces.`,
        ),
      );
    }
  }

  return ok(tokens);
}
