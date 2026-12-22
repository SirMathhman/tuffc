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
  | { readonly kind: "assign"; readonly name: string; readonly value: Expr }
  | { readonly kind: "expression"; readonly value: Expr };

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

/** The tokens and source that every grammar rule reads from. */
type Context = {
  readonly source: string;
  readonly tokens: readonly Token[];
};

/** A parsed node and the position of the first token after it. */
type Parsed<T> = { readonly node: T; readonly next: number };

type Step<T> = Result<Parsed<T>, InterpretTuffError>;

function malformed(source: string, cause: string): InterpretTuffError {
  return new InterpretTuffError(
    "malformed-expression",
    FILE,
    echoInput(source),
    cause,
    `write numbers separated by + - * /, names, and let statements, with a number or name on each side of every operator, and balance any parentheses or braces.`,
  );
}

/** Describes the token at a position for a message. */
function describe(source: string, token: Token | undefined): string {
  if (token === undefined) return `input ends at index ${source.length}`;
  return `found ${JSON.stringify(source.charAt(token.index))} at index ${token.index}`;
}

function parsed<T>(node: T, next: number): Step<T> {
  return ok({ node, next });
}

function fail<T>(ctx: Context, cause: string): Step<T> {
  return err(malformed(ctx.source, cause));
}

/** Parses one operand: a number, a name, a parenthesized expression, or a braced block. */
function parseOperand(ctx: Context, pos: number): Step<Expr> {
  const token = ctx.tokens[pos];
  if (token === undefined) {
    return fail(
      ctx,
      `input ends at index ${ctx.source.length}, where a number is required`,
    );
  }
  if (token.kind === "open-paren") return parseParenthesized(ctx, token, pos);
  if (token.kind === "open-brace") return parseBraced(ctx, pos);
  if (token.kind === "identifier") {
    if (RESERVED.has(token.text)) {
      return fail(
        ctx,
        `found reserved word "${token.text}" at index ${token.index}, where a number or name is required`,
      );
    }
    return parsed({ kind: "identifier", name: token.text }, pos + 1);
  }
  if (token.kind !== "number") {
    return fail(
      ctx,
      `found ${JSON.stringify(ctx.source.charAt(token.index))} at index ${token.index}, where a number is required`,
    );
  }
  return parsed({ kind: "literal", value: BigInt(token.text) }, pos + 1);
}

/** Parses "( expression )". The opening token is at pos. */
function parseParenthesized(
  ctx: Context,
  opener: Token,
  pos: number,
): Step<Expr> {
  const start = pos + 1;
  if (ctx.tokens[start]?.kind === "close-paren") {
    return fail(
      ctx,
      `empty parentheses starting at index ${opener.index}, where a number is required inside "()"`,
    );
  }
  const inner = parseExpression(ctx, start);
  if (!inner.ok) return inner;
  const close = ctx.tokens[inner.value.next];
  if (close?.kind !== "close-paren") {
    return fail(ctx, `${describe(ctx.source, close)}, where ")" is required`);
  }
  return parsed(inner.value.node, inner.value.next + 1);
}

/** Parses "{ statements final-expression }". The opening brace is at pos. */
function parseBraced(ctx: Context, pos: number): Step<Expr> {
  const opener = ctx.tokens[pos];
  if (opener === undefined) {
    return fail(
      ctx,
      `input ends at index ${ctx.source.length}, where "{" is required`,
    );
  }
  return parseItems(ctx, opener, pos + 1, []);
}

/** Parses * and / operators, which bind tighter than + and -. */
function parseTerm(ctx: Context, pos: number): Step<Expr> {
  const first = parseOperand(ctx, pos);
  if (!first.ok) return first;
  let node = first.value.node;
  let next = first.value.next;
  let token = ctx.tokens[next];
  while (token?.kind === "operator" && (token.op === "*" || token.op === "/")) {
    const right = parseOperand(ctx, next + 1);
    if (!right.ok) return right;
    node = {
      kind: "binary",
      op: token.op,
      left: node,
      right: right.value.node,
    };
    next = right.value.next;
    token = ctx.tokens[next];
  }
  return parsed(node, next);
}

/** Parses + and - over terms. Operators associate to the left. */
function parseExpression(ctx: Context, pos: number): Step<Expr> {
  const first = parseTerm(ctx, pos);
  if (!first.ok) return first;
  let node = first.value.node;
  let next = first.value.next;
  let token = ctx.tokens[next];
  while (token?.kind === "operator" && (token.op === "+" || token.op === "-")) {
    const right = parseTerm(ctx, next + 1);
    if (!right.ok) return right;
    node = {
      kind: "binary",
      op: token.op,
      left: node,
      right: right.value.node,
    };
    next = right.value.next;
    token = ctx.tokens[next];
  }
  return parsed(node, next);
}

/** Consumes ";" at pos and returns the position after it. */
function expectSemicolon(
  ctx: Context,
  pos: number,
): Result<number, InterpretTuffError> {
  const semi = ctx.tokens[pos];
  if (semi?.kind !== "semicolon") {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, semi)}, where ";" is required after the statement`,
      ),
    );
  }
  return ok(pos + 1);
}

/** Parses "let [mut] NAME = expression ;". The "let" is at pos. */
function parseLet(ctx: Context, pos: number): Step<Statement> {
  let p = pos + 1;
  let mutable = false;
  const maybeMut = ctx.tokens[p];
  if (maybeMut?.kind === "identifier" && maybeMut.text === "mut") {
    mutable = true;
    p++;
  }
  const nameTok = ctx.tokens[p];
  if (
    nameTok === undefined ||
    nameTok.kind !== "identifier" ||
    RESERVED.has(nameTok.text)
  ) {
    return fail(
      ctx,
      `${describe(ctx.source, nameTok)}, where a name is required after "let"`,
    );
  }
  const eq = ctx.tokens[p + 1];
  if (eq?.kind !== "equals") {
    return fail(ctx, `${describe(ctx.source, eq)}, where "=" is required`);
  }
  const value = parseExpression(ctx, p + 2);
  if (!value.ok) return value;
  const semi = expectSemicolon(ctx, value.value.next);
  if (!semi.ok) return semi;
  return parsed(
    { kind: "let", name: nameTok.text, mutable, value: value.value.node },
    semi.value,
  );
}

/** Parses "NAME = expression ;". The name is at pos. */
function parseAssign(ctx: Context, pos: number): Step<Statement> {
  const nameTok = ctx.tokens[pos];
  if (nameTok?.kind !== "identifier" || RESERVED.has(nameTok.text)) {
    return fail(
      ctx,
      `${describe(ctx.source, nameTok)}, where a name is required before "="`,
    );
  }
  const value = parseExpression(ctx, pos + 2);
  if (!value.ok) return value;
  const semi = expectSemicolon(ctx, value.value.next);
  if (!semi.ok) return semi;
  return parsed(
    { kind: "assign", name: nameTok.text, value: value.value.node },
    semi.value,
  );
}

/**
 * Parses statements and then the final expression of a block (opener set,
 * ends at "}") or of the top level (opener undefined, ends at end of input).
 * An expression followed by ";" is an expression statement.
 */
function parseItems(
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
): Step<Expr> {
  const token = ctx.tokens[pos];
  const atEnd =
    opener === undefined ? token === undefined : token?.kind === "close-brace";
  if (atEnd) {
    if (statements.length > 0) {
      return fail(
        ctx,
        `${describe(ctx.source, token)} comes after a statement, where a final expression is required`,
      );
    }
    if (opener !== undefined) {
      return fail(
        ctx,
        `empty braces starting at index ${opener.index}, where an expression is required inside "{}"`,
      );
    }
    return fail(ctx, `input has no expression, where a number is required`);
  }
  if (token === undefined) {
    return fail(
      ctx,
      `input ends at index ${ctx.source.length}, where "}" is required`,
    );
  }
  if (token.kind === "identifier" && token.text === "let") {
    const stmt = parseLet(ctx, pos);
    if (!stmt.ok) return stmt;
    return parseItems(ctx, opener, stmt.value.next, [
      ...statements,
      stmt.value.node,
    ]);
  }
  if (token.kind === "identifier" && ctx.tokens[pos + 1]?.kind === "equals") {
    const stmt = parseAssign(ctx, pos);
    if (!stmt.ok) return stmt;
    return parseItems(ctx, opener, stmt.value.next, [
      ...statements,
      stmt.value.node,
    ]);
  }

  const result = parseExpression(ctx, pos);
  if (!result.ok) return result;
  const next = ctx.tokens[result.value.next];
  if (next?.kind === "semicolon") {
    return parseItems(ctx, opener, result.value.next + 1, [
      ...statements,
      { kind: "expression", value: result.value.node },
    ]);
  }
  const node: Expr =
    statements.length === 0
      ? result.value.node
      : { kind: "block", statements, result: result.value.node };
  if (opener !== undefined) {
    if (next?.kind !== "close-brace") {
      return fail(ctx, `${describe(ctx.source, next)}, where "}" is required`);
    }
    return parsed(node, result.value.next + 1);
  }
  if (next !== undefined) {
    return fail(
      ctx,
      `${describe(ctx.source, next)}, where an operator or end of input is required`,
    );
  }
  return parsed(node, result.value.next);
}

/**
 * Builds an expression tree from tokens. * and / bind tighter than + and -,
 * operators associate to the left, and parentheses group one expression.
 * The top level and braces hold statements (let, assignment, and expression
 * statements ending with ;) followed by a final expression. Every token must
 * be consumed.
 */
export function parse(
  source: string,
  tokens: Token[],
): Result<Expr, InterpretTuffError> {
  const result = parseItems({ source, tokens }, undefined, 0, []);
  if (!result.ok) return result;
  return ok(result.value.node);
}
