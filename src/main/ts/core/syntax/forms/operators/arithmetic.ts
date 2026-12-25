// The arithmetic and ordering levels of an expression: * /, then + -, then < > <= >=.
import { Operator, TokenKind } from "../../base/tokenize.ts";
import { ExprKind, type Expr } from "../../base/ast.ts";
import { parsed, type Context, type Parsed, type Step } from "../../base/parse-base.ts";
import { err } from "../../../diagnostics/result.ts";

/** Parses one operand, as parseOperand does in parse-expr.ts. Passed in so the two modules do not import each other. */
export type OperandParser = (ctx: Context, pos: number) => Step<Expr>;

/* The operators of each precedence level, from the tightest to the loosest. */
const TERM_OPERATORS = [Operator.Times, Operator.Divide];
const SUM_OPERATORS = [Operator.Plus, Operator.Minus];
const ORDERING_OPERATORS = [
  Operator.Less,
  Operator.Greater,
  Operator.LessEqual,
  Operator.GreaterEqual,
];
/**
 * Continues one precedence level after its left operand. Each right operand is
 * parsed by parseRight, the next tighter level. Operators associate to the left.
 */
export function continueLevel(
  ctx: Context,
  first: Parsed<Expr>,
  operators: readonly Operator[],
  parseRight: (ctx: Context, pos: number) => Step<Expr>,
): Step<Expr> {
  let node = first.node;
  let next = first.next;
  let token = ctx.tokens[next];
  while (token?.kind === TokenKind.Operator && operators.includes(token.op)) {
    const { op } = token;
    const failed = parseRight(ctx, next + 1).match((right) => {
      node = { kind: ExprKind.Binary, op, left: node, right: right.node };
      next = right.next;
      return undefined;
    }, (error) => error);
    if (failed !== undefined) return err(failed);

    token = ctx.tokens[next];
  }

  return parsed(node, next);
}

/** Continues * and / after an operand that has already been parsed. */
function continueTerm(ctx: Context, first: Parsed<Expr>, operand: OperandParser): Step<Expr> {
  return continueLevel(ctx, first, TERM_OPERATORS, operand);
}

/** Parses * and / over operands. */
function parseTerm(ctx: Context, pos: number, operand: OperandParser): Step<Expr> {
  return operand(ctx, pos).andThen((first) => continueTerm(ctx, first, operand));
}

/** Continues + and - after an operand that has already been parsed. */
function continueSum(ctx: Context, first: Parsed<Expr>, operand: OperandParser): Step<Expr> {
  return continueTerm(ctx, first, operand).andThen((left) => continueLevel(ctx, left, SUM_OPERATORS, (inner, at) => parseTerm(inner, at, operand)));
}

/** Parses + and - over terms. */
function parseSum(ctx: Context, pos: number, operand: OperandParser): Step<Expr> {
  return operand(ctx, pos).andThen((first) => continueSum(ctx, first, operand));
}

/** Continues < > <= >= after an operand that has already been parsed. */
export function continueOrdering(ctx: Context, first: Parsed<Expr>, operand: OperandParser): Step<Expr> {
  return continueSum(ctx, first, operand).andThen((left) => continueLevel(ctx, left, ORDERING_OPERATORS, (inner, at) => parseSum(inner, at, operand)));
}

/** Parses < > <= >= over sums. */
export function parseOrdering(ctx: Context, pos: number, operand: OperandParser): Step<Expr> {
  return operand(ctx, pos).andThen((first) => continueOrdering(ctx, first, operand));
}
