import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import type { Operator, Token } from "./tokenize.ts";

const FILE = "src/interpret/parse.ts";

/** Words that cannot be used as names. */
const RESERVED = new Set(["let", "mut"]);

export type Statement =
  | {
      readonly kind: "let";
      readonly name: string;
      readonly mutable: boolean;
      readonly value: Expr;
    }
  | { readonly kind: "assign"; readonly name: string; readonly value: Expr };

export type Expr =
  | { readonly kind: "literal"; readonly value: bigint }
  | { readonly kind: "identifier"; readonly name: string }
  | {
      readonly kind: "binary";
      readonly op: Operator;
      readonly left: Expr;
      readonly right: Expr;
    }
  | {
      readonly kind: "block";
      readonly statements: readonly Statement[];
      readonly result: Expr;
    };

function malformed(source: string, cause: string): InterpretTuffError {
  return new InterpretTuffError(
    "malformed-expression",
    FILE,
    echoInput(source),
    cause,
    `write numbers separated by + - * /, names, and let statements, with a number or name on each side of every operator, and balance any parentheses or braces.`,
  );
}

/** Describes the token at the current position for a message. */
function describe(source: string, token: Token | undefined): string {
  if (token === undefined) return `input ends at index ${source.length}`;
  return `found ${JSON.stringify(source.charAt(token.index))} at index ${token.index}`;
}

/**
 * Builds an expression tree from tokens. * and / bind tighter than + and -,
 * operators associate to the left, and parentheses group a sub-expression
 * into one operand. Braces and the top level hold statements (let and
 * assignment, each ending with ;) followed by a final expression. Every
 * token must be consumed.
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
    if (token.kind === "open-paren") return parseParenthesized(token);
    if (token.kind === "open-brace") return parseBraced(token);
    if (token.kind === "identifier") {
      if (RESERVED.has(token.text)) {
        return err(
          malformed(
            source,
            `found reserved word "${token.text}" at index ${token.index}, where a number or name is required`,
          ),
        );
      }
      pos++;
      return ok({ kind: "identifier", name: token.text });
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

  function parseParenthesized(opener: Token): Result<Expr, InterpretTuffError> {
    pos++;
    if (tokens[pos]?.kind === "close-paren") {
      return err(
        malformed(
          source,
          `empty parentheses starting at index ${opener.index}, where a number is required inside "()"`,
        ),
      );
    }
    const inner = parseExpression();
    if (!inner.ok) return inner;
    const close = tokens[pos];
    if (close?.kind !== "close-paren") {
      return err(
        malformed(source, `${describe(source, close)}, where ")" is required`),
      );
    }
    pos++;
    return inner;
  }

  function parseBraced(opener: Token): Result<Expr, InterpretTuffError> {
    pos++;
    return parseSequence(opener, []);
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

  /** Consumes ";" after a statement, or returns the error. */
  function expectSemicolon(): Result<void, InterpretTuffError> {
    const semi = tokens[pos];
    if (semi?.kind !== "semicolon") {
      return err(
        malformed(
          source,
          `${describe(source, semi)}, where ";" is required after the statement`,
        ),
      );
    }
    pos++;
    return ok(undefined);
  }

  function parseLet(): Result<Statement, InterpretTuffError> {
    pos++;
    let mutable = false;
    const maybeMut = tokens[pos];
    if (maybeMut?.kind === "identifier" && maybeMut.text === "mut") {
      mutable = true;
      pos++;
    }
    const nameTok = tokens[pos];
    if (
      nameTok === undefined ||
      nameTok.kind !== "identifier" ||
      RESERVED.has(nameTok.text)
    ) {
      return err(
        malformed(
          source,
          `${describe(source, nameTok)}, where a name is required after "let"`,
        ),
      );
    }
    pos++;
    const eq = tokens[pos];
    if (eq?.kind !== "equals") {
      return err(
        malformed(source, `${describe(source, eq)}, where "=" is required`),
      );
    }
    pos++;
    const value = parseExpression();
    if (!value.ok) return value;
    const semi = expectSemicolon();
    if (!semi.ok) return semi;
    return ok({ kind: "let", name: nameTok.text, mutable, value: value.value });
  }

  function parseAssign(): Result<Statement, InterpretTuffError> {
    const nameTok = tokens[pos];
    if (nameTok?.kind !== "identifier" || RESERVED.has(nameTok.text)) {
      return err(
        malformed(
          source,
          `${describe(source, nameTok)}, where a name is required before "="`,
        ),
      );
    }
    pos += 2;
    const value = parseExpression();
    if (!value.ok) return value;
    const semi = expectSemicolon();
    if (!semi.ok) return semi;
    return ok({ kind: "assign", name: nameTok.text, value: value.value });
  }

  /**
   * Parses statements and then the final expression of a block (opener set,
   * ends at "}") or of the top level (opener undefined, ends at end of input).
   */
  function parseSequence(
    opener: Token | undefined,
    statements: readonly Statement[],
  ): Result<Expr, InterpretTuffError> {
    const token = tokens[pos];
    const atEnd =
      opener === undefined
        ? token === undefined
        : token?.kind === "close-brace";
    if (atEnd) {
      if (statements.length > 0) {
        return err(
          malformed(
            source,
            `${describe(source, token)} comes after a let or assignment, where a final expression is required`,
          ),
        );
      }
      if (opener !== undefined) {
        return err(
          malformed(
            source,
            `empty braces starting at index ${opener.index}, where an expression is required inside "{}"`,
          ),
        );
      }
      return err(
        malformed(
          source,
          `input has no expression, where a number is required`,
        ),
      );
    }
    if (token === undefined) {
      return err(
        malformed(
          source,
          `input ends at index ${source.length}, where "}" is required`,
        ),
      );
    }
    if (token.kind === "identifier" && token.text === "let") {
      const stmt = parseLet();
      if (!stmt.ok) return stmt;
      return parseSequence(opener, [...statements, stmt.value]);
    }
    if (token.kind === "identifier" && tokens[pos + 1]?.kind === "equals") {
      const stmt = parseAssign();
      if (!stmt.ok) return stmt;
      return parseSequence(opener, [...statements, stmt.value]);
    }

    const result = parseExpression();
    if (!result.ok) return result;
    const next = tokens[pos];
    if (next?.kind === "semicolon") {
      return err(
        malformed(
          source,
          `found ";" at index ${next.index}, where the final expression must not end with ";"`,
        ),
      );
    }
    if (opener !== undefined) {
      if (next?.kind !== "close-brace") {
        return err(
          malformed(source, `${describe(source, next)}, where "}" is required`),
        );
      }
      pos++;
    } else if (next !== undefined) {
      return err(
        malformed(
          source,
          `${describe(source, next)}, where an operator or end of input is required`,
        ),
      );
    }
    return ok(
      statements.length === 0
        ? result.value
        : { kind: "block", statements, result: result.value },
    );
  }

  return parseSequence(undefined, []);
}
