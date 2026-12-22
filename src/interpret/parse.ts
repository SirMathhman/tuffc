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
    `write numbers separated by + - * /, with a number on each side of every operator.`,
  );
}

/**
 * Builds an expression tree from tokens. * and / bind tighter than + and -,
 * and operators associate to the left. Every token must be consumed.
 */
export function parse(source: string, tokens: Token[]): Expr {
  let pos = 0;

  const parseOperand = (): Expr => {
    const token = tokens[pos];
    if (token === undefined) {
      throw malformed(
        source,
        `input ends at index ${source.length}, where a number is required`,
      );
    }
    if (token.kind === "operator") {
      throw malformed(
        source,
        `found ${JSON.stringify(source.charAt(token.index))} at index ${token.index}, where a number is required`,
      );
    }
    pos++;
    return { kind: "literal", value: BigInt(token.text) };
  };

  const parseTerm = (): Expr => {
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
  };

  let left = parseTerm();
  let token = tokens[pos];
  while (token?.kind === "operator" && (token.op === "+" || token.op === "-")) {
    pos++;
    left = { kind: "binary", op: token.op, left, right: parseTerm() };
    token = tokens[pos];
  }

  const leftover = tokens[pos];
  if (leftover !== undefined) {
    throw malformed(
      source,
      `found ${JSON.stringify(source.charAt(leftover.index))} at index ${leftover.index}, where an operator or end of input is required`,
    );
  }
  return left;
}
