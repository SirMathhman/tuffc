import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { NUMBER_SUFFIXES, Operator, TokenKind, type Token } from "./tokenize.ts";
import { ExprKind, type Expr, type Statement } from "./ast.ts";

/** Words that cannot be used as names. */
export const RESERVED = new Set(["let", "mut", "true", "false", "if", "else", "while"]);

/**
 * The tokens and source that every grammar rule reads from. parseBlock parses
 * a braced block at a position. It is passed in because expressions and blocks
 * are mutually recursive, so the two parsers live in different files.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the parser context holds a function, which the rule cannot classify
export interface Context {
  readonly source: string;
  readonly tokens: readonly Token[];
  readonly parseBlock: (ctx: Context, pos: number) => Step<Expr>;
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
  fix: string = DEFAULT_FIX,
): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.parse,
    echoInput(source),
    cause,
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

export function fail<T>(ctx: Context, cause: string): Step<T> {
  return err(malformed(ctx.source, cause));
}

/** Counts the consecutive * tokens that start at pos. */
export function countStars(ctx: Context, pos: number): number {
  let count = 0;
  let token = ctx.tokens[pos + count];
  while (token?.kind === TokenKind.Operator && token.op === Operator.Times) {
    count++;
    token = ctx.tokens[pos + count];
  }

  return count;
}

/**
 * Parses one operand: a primary value followed by any number of [index]
 * suffixes. A ! before an operand applies to the whole operand, indexes included.
 */
export function parseOperand(ctx: Context, pos: number, suffixes = true): Step<Expr> {
  const first = parsePrimary(ctx, pos);
  if (!first.ok || !suffixes) return first;

  return continueIndex(ctx, first.value);
}

/** Continues with each [index] after an operand that has already been parsed. Each index applies to what comes before it. */
function continueIndex(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  let node = first.node;
  let next = first.next;
  while (ctx.tokens[next]?.kind === TokenKind.OpenBracket) {
    const index = parseExpression(ctx, next + 1);
    if (!index.ok) return index;

    const close = ctx.tokens[index.value.next];
    if (close?.kind !== TokenKind.CloseBracket) {
      return fail(ctx, `${describe(ctx.source, close)}, where "]" is required to close the index`);
    }

    node = { kind: ExprKind.Index, target: node, index: index.value.node };
    next = index.value.next + 1;
  }

  return parsed(node, next);
}

/** Parses one primary value: a number, a boolean, a name, a parenthesized expression, a braced block, an array, or ! before an operand. */
function parsePrimary(ctx: Context, pos: number): Step<Expr> {
  const token = ctx.tokens[pos];
  if (token === undefined) {
    return fail(
      ctx,
      `input ends at index ${ctx.source.length}, where a value is required`,
    );
  }
  if (token.kind === TokenKind.Operator && token.op === Operator.Times) {
    const levels = countStars(ctx, pos);
    const name = ctx.tokens[pos + levels];
    if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
      return fail(
        ctx,
        `${describe(ctx.source, name)}, where a name is required after "*"`,
      );
    }

    return parsed({ kind: ExprKind.Deref, name: name.text, levels }, pos + levels + 1);
  }
  if (token.kind === TokenKind.Not) {
    const operand = parseOperand(ctx, pos + 1);
    if (!operand.ok) return operand;

    return parsed({ kind: ExprKind.Not, operand: operand.value.node }, operand.value.next);
  }
  if (token.kind === TokenKind.OpenParen) return parseParenthesized(ctx, token, pos);
  if (token.kind === TokenKind.OpenBracket) return parseArray(ctx, token, pos);
  if (token.kind === TokenKind.OpenBrace) return ctx.parseBlock(ctx, pos);
  if (token.kind === TokenKind.Identifier) {
    if (token.text === "if") return parseIf(ctx, pos);
    if (token.text === "true" || token.text === "false") {
      return parsed(
        { kind: ExprKind.Boolean, value: token.text === "true" },
        pos + 1,
      );
    }
    if (RESERVED.has(token.text)) {
      return fail(
        ctx,
        `found reserved word "${token.text}" at index ${token.index}, where a number or name is required`,
      );
    }

    return parsed({ kind: ExprKind.Identifier, name: token.text }, pos + 1);
  }
  if (token.kind !== TokenKind.Number) {
    return fail(
      ctx,
      `found ${JSON.stringify(ctx.source.charAt(token.index))} at index ${token.index}, where a value is required`,
    );
  }

  const suffix = NUMBER_SUFFIXES.find((candidate) => token.text.endsWith(candidate)) ?? "";
  const digits = token.text.slice(0, token.text.length - suffix.length);
  return parsed({ kind: ExprKind.Literal, value: BigInt(digits), suffix }, pos + 1);
}

/** Parses "[ element, ... ]". The opening bracket is at pos. */
function parseArray(ctx: Context, opener: Token, pos: number): Step<Expr> {
  if (ctx.tokens[pos + 1]?.kind === TokenKind.CloseBracket) {
    return fail(
      ctx,
      `empty brackets starting at index ${opener.index}, where an array needs at least one element inside "[]"`,
    );
  }

  const elements = parseElements(ctx, pos + 1);
  if (!elements.ok) return elements;

  const close = ctx.tokens[elements.value.next];
  if (close?.kind !== TokenKind.CloseBracket) {
    return fail(ctx, `${describe(ctx.source, close)}, where "," or "]" is required after an array element`);
  }

  return parsed(
    { kind: ExprKind.Array, elements: elements.value.node },
    elements.value.next + 1,
  );
}

/** Parses one or more expressions separated by commas, starting at pos. */
function parseElements(ctx: Context, pos: number): Step<readonly Expr[]> {
  const first = parseExpression(ctx, pos);
  if (!first.ok) return first;

  if (ctx.tokens[first.value.next]?.kind !== TokenKind.Comma) {
    return parsed([first.value.node], first.value.next);
  }

  const rest = parseElements(ctx, first.value.next + 1);
  if (!rest.ok) return rest;

  return parsed([first.value.node, ...rest.value.node], rest.value.next);
}

/** Parses "( expression )". The opening token is at pos. */
function parseParenthesized(
  ctx: Context,
  opener: Token,
  pos: number,
): Step<Expr> {
  const start = pos + 1;
  if (ctx.tokens[start]?.kind === TokenKind.CloseParen) {
    return fail(
      ctx,
      `empty parentheses starting at index ${opener.index}, where a value is required inside "()"`,
    );
  }

  const inner = parseExpression(ctx, start);
  if (!inner.ok) return inner;

  const close = ctx.tokens[inner.value.next];
  if (close?.kind !== TokenKind.CloseParen) {
    return fail(ctx, `${describe(ctx.source, close)}, where ")" is required`);
  }

  return parsed(inner.value.node, inner.value.next + 1);
}

/** Parses "if operand operand else operand". The "if" is at pos. */
function parseIf(ctx: Context, pos: number): Step<Expr> {
  const condition = parseOperand(ctx, pos + 1, false);
  if (!condition.ok) return condition;

  const thenBranch = parseOperand(ctx, condition.value.next);
  if (!thenBranch.ok) {
    if (ctx.tokens[pos + 1]?.kind === TokenKind.OpenParen) return thenBranch;

    return err(
      malformed(
        ctx.source,
        thenBranch.error.cause,
        `wrap the condition in parentheses, such as if (1 < 2) 2 else 3`,
      ),
    );
  }

  const elseToken = ctx.tokens[thenBranch.value.next];
  if (elseToken?.kind !== TokenKind.Identifier || elseToken.text !== "else") {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, elseToken)}, where "else" is required after the then branch of "if"`,
        `add "else" and a value after the then branch, such as if (true) 2 else 3`,
      ),
    );
  }

  const elseBranch = parseOperand(ctx, thenBranch.value.next + 1);
  if (!elseBranch.ok) return elseBranch;

  return parsed(
    {
      kind: ExprKind.If,
      condition: condition.value.node,
      thenBranch: thenBranch.value.node,
      elseBranch: elseBranch.value.node,
    },
    elseBranch.value.next,
  );
}

/* The operators of each precedence level, from the tightest to the loosest. */
const TERM_OPERATORS = [Operator.Times, Operator.Divide];
const SUM_OPERATORS = [Operator.Plus, Operator.Minus];
const ORDERING_OPERATORS = [
  Operator.Less,
  Operator.Greater,
  Operator.LessEqual,
  Operator.GreaterEqual,
];
const EQUALITY_OPERATORS = [Operator.Equal, Operator.NotEqual];
const AND_OPERATORS = [Operator.And];
const OR_OPERATORS = [Operator.Or];

/**
 * Continues one precedence level after its left operand. Each right operand is
 * parsed by parseRight, the next tighter level. Operators associate to the left.
 */
function continueLevel(
  ctx: Context,
  first: Parsed<Expr>,
  operators: readonly Operator[],
  parseRight: (ctx: Context, pos: number) => Step<Expr>,
): Step<Expr> {
  let node = first.node;
  let next = first.next;
  let token = ctx.tokens[next];
  while (token?.kind === TokenKind.Operator && operators.includes(token.op)) {
    const right = parseRight(ctx, next + 1);
    if (!right.ok) return right;

    node = {
      kind: ExprKind.Binary,
      op: token.op,
      left: node,
      right: right.value.node,
    };
    next = right.value.next;
    token = ctx.tokens[next];
  }

  return parsed(node, next);
}

/** Continues * and / after an operand that has already been parsed. */
function continueTerm(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  return continueLevel(ctx, first, TERM_OPERATORS, parseOperand);
}

/** Parses * and / over operands. */
function parseTerm(ctx: Context, pos: number): Step<Expr> {
  const first = parseOperand(ctx, pos);
  if (!first.ok) return first;

  return continueTerm(ctx, first.value);
}

/** Continues + and - after an operand that has already been parsed. */
function continueSum(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  const left = continueTerm(ctx, first);
  if (!left.ok) return left;

  return continueLevel(ctx, left.value, SUM_OPERATORS, parseTerm);
}

/** Parses + and - over terms. */
function parseSum(ctx: Context, pos: number): Step<Expr> {
  const first = parseOperand(ctx, pos);
  if (!first.ok) return first;

  return continueSum(ctx, first.value);
}

/** Continues < > <= >= after an operand that has already been parsed. */
function continueOrdering(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  const left = continueSum(ctx, first);
  if (!left.ok) return left;

  return continueLevel(ctx, left.value, ORDERING_OPERATORS, parseSum);
}

/** Parses < > <= >= over sums. */
function parseOrdering(ctx: Context, pos: number): Step<Expr> {
  const first = parseOperand(ctx, pos);
  if (!first.ok) return first;

  return continueOrdering(ctx, first.value);
}

/** Continues == and != after an operand that has already been parsed. */
function continueEquality(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  const left = continueOrdering(ctx, first);
  if (!left.ok) return left;

  return continueLevel(ctx, left.value, EQUALITY_OPERATORS, parseOrdering);
}

/** Parses == and != over orderings. */
function parseEquality(ctx: Context, pos: number): Step<Expr> {
  const first = parseOperand(ctx, pos);
  if (!first.ok) return first;

  return continueEquality(ctx, first.value);
}

/** Continues && after an operand that has already been parsed. */
function continueAnd(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  const left = continueEquality(ctx, first);
  if (!left.ok) return left;

  return continueLevel(ctx, left.value, AND_OPERATORS, parseEquality);
}

/** Parses && over equalities. */
function parseAnd(ctx: Context, pos: number): Step<Expr> {
  const first = parseOperand(ctx, pos);
  if (!first.ok) return first;

  return continueAnd(ctx, first.value);
}

/** Parses a whole expression. || binds loosest. */
export function parseExpression(ctx: Context, pos: number): Step<Expr> {
  const first = parseOperand(ctx, pos);
  if (!first.ok) return first;

  return continueExpression(ctx, first.value);
}

/** Continues an expression after an operand that has already been parsed. */
export function continueExpression(
  ctx: Context,
  first: Parsed<Expr>,
): Step<Expr> {
  const left = continueAnd(ctx, first);
  if (!left.ok) return left;

  return continueLevel(ctx, left.value, OR_OPERATORS, parseAnd);
}

/** Builds a block node, or the bare expression when there are no statements. */
export function blockNode(
  statements: readonly Statement[],
  result: Expr,
): Expr {
  return statements.length === 0
    ? result
    : { kind: ExprKind.Block, statements, result };
}

