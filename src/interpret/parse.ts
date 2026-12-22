import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";
import type { Operator, Token } from "./tokenize.ts";

const FILE = "src/interpret/parse.ts";

export type Expr =
  | { kind: "literal"; value: bigint }
  | { kind: "binary"; op: Operator; left: Expr; right: Expr };

function malformed(source: string, cause: string): InterpretTuffError {
  return new InterpretTuffError(
    "malformed-expression",
    FILE,
    echoInput(source),
    cause,
    `write numbers separated by + - * /, with a number on each side of every operator, and balance any parentheses.`,
  );
}

/**
 * Builds an expression tree from tokens. * and / bind tighter than + and -,
 * operators associate to the left, and parentheses group a sub-expression
 * into one operand. Every token must be consumed.
 */
export function parse(source: string, tokens: Token[]): Expr {
  let pos = 0;

  function parseOperand(): Expr {
    const token = tokens[pos];
    if (token === undefined) {
      throw malformed(
        source,
        `input ends at index ${source.length}, where a number is required`,
      );
    }
    if (token.kind === "open-paren") {
      pos++;
      const first = tokens[pos];
      if (first?.kind === "close-paren") {
        throw malformed(
          source,
          `empty parentheses starting at index ${token.index}, where a number is required inside "()"`,
        );
      }
      const inner = parseExpression();
      const close = tokens[pos];
      if (close === undefined) {
        throw malformed(
          source,
          `input ends at index ${source.length}, where ")" is required`,
        );
      }
      if (close.kind !== "close-paren") {
        throw malformed(
          source,
          `found ${JSON.stringify(source.charAt(close.index))} at index ${close.index}, where ")" is required`,
        );
      }
      pos++;
      return inner;
    }
    if (token.kind !== "number") {
      throw malformed(
        source,
        `found ${JSON.stringify(source.charAt(token.index))} at index ${token.index}, where a number is required`,
      );
    }
    pos++;
    return { kind: "literal", value: BigInt(token.text) };
  }

  function parseTerm(): Expr {
    let left = parseOperand();
    let token = tokens[pos];
    while (
      token?.kind === "operator" &&
      (token.op === "*" || token.op === "/")
    ) {
      pos++;
      left = { kind: "binary", op: token.op, left, right: parseOperand() };
      token = tokens[pos];
    }
    return left;
  }

  function parseExpression(): Expr {
    let left = parseTerm();
    let token = tokens[pos];
    while (
      token?.kind === "operator" &&
      (token.op === "+" || token.op === "-")
    ) {
      pos++;
      left = { kind: "binary", op: token.op, left, right: parseTerm() };
      token = tokens[pos];
    }
    return left;
  }

  const tree = parseExpression();
  const leftover = tokens[pos];
  if (leftover !== undefined) {
    throw malformed(
      source,
      `found ${JSON.stringify(source.charAt(leftover.index))} at index ${leftover.index}, where an operator or end of input is required`,
    );
  }
  return tree;
}
