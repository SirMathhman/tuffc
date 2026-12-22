import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { Operator, TokenKind, type Token } from "./tokenize.ts";

/** The file that reports parser errors. */

/** Words that cannot be used as names. */
export const RESERVED = new Set(["let", "mut", "true", "false"]);

/** The kind of each statement. Each member's value is the kind's name. */
export enum StatementKind {
  Let = "let",
  Assign = "assign",
  Expression = "expression",
  Block = "block",
  LetRef = "let-ref",
  AssignDeref = "assign-deref",
}

/** The kind of each expression. Each member's value is the kind's name. */
export enum ExprKind {
  Deref = "deref",
  Literal = "literal",
  Boolean = "boolean",
  Identifier = "identifier",
  Binary = "binary",
  Not = "not",
  Block = "block",
}

export interface LetStatement {
  readonly kind: StatementKind.Let;
  readonly name: string;
  readonly mutable: boolean;
  readonly value: Expr;
}

export interface AssignStatement {
  readonly kind: StatementKind.Assign;
  readonly name: string;
  readonly value: Expr;
}

export interface ExpressionStatement {
  readonly kind: StatementKind.Expression;
  readonly value: Expr;
}

export interface BlockStatement {
  readonly kind: StatementKind.Block;
  readonly statements: readonly Statement[];
}

/** let NAME = &[mut] TARGET ; binds NAME to a reference to TARGET. */
export interface LetRefStatement {
  readonly kind: StatementKind.LetRef;
  readonly name: string;
  readonly mutable: boolean;
  readonly target: string;
  readonly writable: boolean;
}

/** *NAME = expression ; writes through the reference NAME. levels counts the * marks. */
export interface AssignDerefStatement {
  readonly kind: StatementKind.AssignDeref;
  readonly name: string;
  readonly levels: number;
  readonly value: Expr;
}

// eslint-disable-next-line functional/type-declaration-immutability -- the statement lists are built once by the parser and never mutated
export type Statement =
  | LetStatement
  | AssignStatement
  | ExpressionStatement
  | BlockStatement
  | LetRefStatement
  | AssignDerefStatement;

/** *NAME reads the value that the reference NAME points to. **NAME follows two references. levels counts the * marks. */
export interface DerefExpr {
  readonly kind: ExprKind.Deref;
  readonly name: string;
  readonly levels: number;
}

export interface LiteralExpr {
  readonly kind: ExprKind.Literal;
  readonly value: bigint;
}

/** true or false. */
export interface BooleanExpr {
  readonly kind: ExprKind.Boolean;
  readonly value: boolean;
}

export interface IdentifierExpr {
  readonly kind: ExprKind.Identifier;
  readonly name: string;
}

export interface BinaryExpr {
  readonly kind: ExprKind.Binary;
  readonly op: Operator;
  readonly left: Expr;
  readonly right: Expr;
}

/** !operand. */
// eslint-disable-next-line functional/type-declaration-immutability -- the expression tree is built once by the parser and never mutated
export interface NotExpr {
  readonly kind: ExprKind.Not;
  readonly operand: Expr;
}

// eslint-disable-next-line functional/type-declaration-immutability -- the statements of a block are built once by the parser and never mutated
export interface BlockExpr {
  readonly kind: ExprKind.Block;
  readonly statements: readonly Statement[];
  readonly result: Expr;
}

// eslint-disable-next-line functional/type-declaration-immutability -- the expression tree is built once by the parser and never mutated
export type Expr =
  | LiteralExpr
  | BooleanExpr
  | IdentifierExpr
  | DerefExpr
  | BinaryExpr
  | NotExpr
  | BlockExpr;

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

/** Parses one operand: a number, a boolean, a name, a parenthesized expression, a braced block, or ! before an operand. */
export function parseOperand(ctx: Context, pos: number): Step<Expr> {
  const token = ctx.tokens[pos];
  if (token === undefined) {
    return fail(
      ctx,
      `input ends at index ${ctx.source.length}, where a number is required`,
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
  if (token.kind === TokenKind.OpenBrace) return ctx.parseBlock(ctx, pos);
  if (token.kind === TokenKind.Identifier) {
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
      `found ${JSON.stringify(ctx.source.charAt(token.index))} at index ${token.index}, where a number is required`,
    );
  }

  return parsed({ kind: ExprKind.Literal, value: BigInt(token.text) }, pos + 1);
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
      `empty parentheses starting at index ${opener.index}, where a number is required inside "()"`,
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

/* The operators of each precedence level, from the tightest to the loosest. */
const TERM_OPERATORS = [Operator.Times, Operator.Divide];
const SUM_OPERATORS = [Operator.Plus, Operator.Minus];
const COMPARISON_OPERATORS = [
  Operator.Equal,
  Operator.NotEqual,
  Operator.Less,
  Operator.Greater,
  Operator.LessEqual,
  Operator.GreaterEqual,
];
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

/** Continues == != < > <= >= after an operand that has already been parsed. */
function continueComparison(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  const left = continueSum(ctx, first);
  if (!left.ok) return left;

  return continueLevel(ctx, left.value, COMPARISON_OPERATORS, parseSum);
}

/** Parses comparisons over sums. */
function parseComparison(ctx: Context, pos: number): Step<Expr> {
  const first = parseOperand(ctx, pos);
  if (!first.ok) return first;

  return continueComparison(ctx, first.value);
}

/** Continues && after an operand that has already been parsed. */
function continueAnd(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  const left = continueComparison(ctx, first);
  if (!left.ok) return left;

  return continueLevel(ctx, left.value, AND_OPERATORS, parseComparison);
}

/** Parses && over comparisons. */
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
