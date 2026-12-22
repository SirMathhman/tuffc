import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import type { Operator, Token } from "./tokenize.ts";

const FILE = "src/interpret/parse.ts";

export type Expr =
  | { readonly kind: "literal"; readonly value: bigint }
  | {
      readonly kind: "binary";
      readonly op: Operator;
      readonly left: Expr;
      readonly right: Expr;
    };

/** Each grouping symbol: the token that closes it, the closing character, and a name for messages. */
const GROUPS = {
  "open-paren": { closeKind: "close-paren", closer: ")", label: "parentheses" },
  "open-brace": { closeKind: "close-brace", closer: "}", label: "braces" },
} as const;

function malformed(source: string, cause: string): InterpretTuffError {
  return new InterpretTuffError(
    "malformed-expression",
    FILE,
    echoInput(source),
    cause,
    `write numbers separated by + - * /, with a number on each side of every operator, and balance any parentheses or braces.`,
  );
}

/**
 * Builds an expression tree from tokens. * and / bind tighter than + and -,
 * operators associate to the left, and parentheses or braces group a sub-expression
 * into one operand. Every token must be consumed.
 */
export function parse(
  source: string,
  tokens: Token[],
): Result<Expr, InterpretTuffError> {
  let pos = 0;

  function parseOperand(): Result<Expr, InterpretTuffError> {
    const token = tokens[pos];
    if (token === undefined) {
      return err(
        malformed(
          source,
          `input ends at index ${source.length}, where a number is required`,
        ),
      );
    }
    if (token.kind === "open-paren" || token.kind === "open-brace") {
      const group = GROUPS[token.kind];
      const opener = source.charAt(token.index);
      pos++;
      const first = tokens[pos];
      if (first?.kind === group.closeKind) {
        return err(
          malformed(
            source,
            `empty ${group.label} starting at index ${token.index}, where a number is required inside "${opener}${group.closer}"`,
          ),
        );
      }
      const inner = parseExpression();
      if (!inner.ok) return inner;
      const close = tokens[pos];
      if (close === undefined) {
        return err(
          malformed(
            source,
            `input ends at index ${source.length}, where "${group.closer}" is required`,
          ),
        );
      }
      if (close.kind !== group.closeKind) {
        return err(
          malformed(
            source,
            `found ${JSON.stringify(source.charAt(close.index))} at index ${close.index}, where "${group.closer}" is required`,
          ),
        );
      }
      pos++;
      return inner;
    }
    if (token.kind !== "number") {
      return err(
        malformed(
          source,
          `found ${JSON.stringify(source.charAt(token.index))} at index ${token.index}, where a number is required`,
        ),
      );
    }
    pos++;
    return ok({ kind: "literal", value: BigInt(token.text) });
  }

  function parseTerm(): Result<Expr, InterpretTuffError> {
    const first = parseOperand();
    if (!first.ok) return first;
    let left = first.value;
    let token = tokens[pos];
    while (
      token?.kind === "operator" &&
      (token.op === "*" || token.op === "/")
    ) {
      pos++;
      const right = parseOperand();
      if (!right.ok) return right;
      left = { kind: "binary", op: token.op, left, right: right.value };
      token = tokens[pos];
    }
    return ok(left);
  }

  function parseExpression(): Result<Expr, InterpretTuffError> {
    const first = parseTerm();
    if (!first.ok) return first;
    let left = first.value;
    let token = tokens[pos];
    while (
      token?.kind === "operator" &&
      (token.op === "+" || token.op === "-")
    ) {
      pos++;
      const right = parseTerm();
      if (!right.ok) return right;
      left = { kind: "binary", op: token.op, left, right: right.value };
      token = tokens[pos];
    }
    return ok(left);
  }

  const tree = parseExpression();
  if (!tree.ok) return tree;
  const leftover = tokens[pos];
  if (leftover !== undefined) {
    return err(
      malformed(
        source,
        `found ${JSON.stringify(source.charAt(leftover.index))} at index ${leftover.index}, where an operator or end of input is required`,
      ),
    );
  }
  return tree;
}
