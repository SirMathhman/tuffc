import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";

const FILE = "src/interpret/tokenize.ts";

export type Operator = "+" | "-" | "*" | "/";

export type Token =
  | { kind: "number"; text: string; index: number }
  | { kind: "operator"; op: Operator; index: number }
  | { kind: "open-paren"; index: number }
  | { kind: "close-paren"; index: number }
  | { kind: "open-brace"; index: number }
  | { kind: "close-brace"; index: number };

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}

function isOperator(c: string): c is Operator {
  return c === "+" || c === "-" || c === "*" || c === "/";
}

/** Splits source text into number, operator, parenthesis, and brace tokens. Spaces and tabs separate tokens and are dropped. */
export function tokenize(source: string): Token[] {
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
      throw new InterpretTuffError(
        "unknown-character",
        FILE,
        echoInput(source),
        `found ${JSON.stringify(c)} at index ${i}, which is not a digit, operator, parenthesis, brace, or space`,
        `use only digits 0-9, the operators + - * /, parentheses, braces, and spaces.`,
      );
    }
  }
  return tokens;
}
