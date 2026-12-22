import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";

const FILE = "src/interpret/tokenize.ts";

export type Operator = "+" | "-" | "*" | "/";

export type Token =
  | { readonly kind: "number"; readonly text: string; readonly index: number }
  | { readonly kind: "operator"; readonly op: Operator; readonly index: number }
  | { readonly kind: "open-paren"; readonly index: number }
  | { readonly kind: "close-paren"; readonly index: number }
  | { readonly kind: "open-brace"; readonly index: number }
  | { readonly kind: "close-brace"; readonly index: number };

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}

function isOperator(c: string): c is Operator {
  return c === "+" || c === "-" || c === "*" || c === "/";
}

/** Splits source text into number, operator, parenthesis, and brace tokens. Spaces and tabs separate tokens and are dropped. */
export function tokenize(source: string): Result<Token[], InterpretTuffError> {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source.charAt(i);
    if (c === " " || c === "\t") {
      i++;
    } else if (isDigit(c)) {
      const start = i;
      while (i < source.length && isDigit(source.charAt(i))) i++;
      tokens.push({
        kind: "number",
        text: source.slice(start, i),
        index: start,
      });
    } else if (isOperator(c)) {
      tokens.push({ kind: "operator", op: c, index: i });
      i++;
    } else if (c === "(") {
      tokens.push({ kind: "open-paren", index: i });
      i++;
    } else if (c === ")") {
      tokens.push({ kind: "close-paren", index: i });
      i++;
    } else if (c === "{") {
      tokens.push({ kind: "open-brace", index: i });
      i++;
    } else if (c === "}") {
      tokens.push({ kind: "close-brace", index: i });
      i++;
    } else {
      return err(
        new InterpretTuffError(
          "unknown-character",
          FILE,
          echoInput(source),
          `found ${JSON.stringify(c)} at index ${i}, which is not a digit, operator, parenthesis, brace, or space`,
          `use only digits 0-9, the operators + - * /, parentheses, braces, and spaces.`,
        ),
      );
    }
  }
  return ok(tokens);
}
