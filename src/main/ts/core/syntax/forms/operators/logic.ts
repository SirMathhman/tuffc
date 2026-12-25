// The equality and logic levels of an expression: == != and "is", then &&, then ||.
import { Operator, TokenKind, type Token } from "../../base/tokenize.ts";
import { ExprKind, type Expr } from "../../base/ast.ts";
import { parsed, type Context, type Parsed, type Step } from "../../base/parse-base.ts";
import { parseType, receiverType } from "../../types/parsing/parse-type.ts";
import { parseRefinement } from "../../types/parsing/parse-refinement.ts";
import { opensPattern, parseIsPattern } from "../match/parse-pattern.ts";
import { continueLevel, continueOrdering, parseOrdering, type OperandParser } from "./arithmetic.ts";

const EQUALITY_OPERATORS = [Operator.Equal, Operator.NotEqual];
const AND_OPERATORS = [Operator.And];
const OR_OPERATORS = [Operator.Or];

/** Continues == != and "is" after an operand that has already been parsed. */
function continueEquality(ctx: Context, first: Parsed<Expr>, operand: OperandParser): Step<Expr> {
  return continueOrdering(ctx, first, operand).andThen((left) => continueEqualityFrom(ctx, left, operand));
}

function isIsWord(token: Token | undefined): boolean {
  return token?.kind === TokenKind.Identifier && token.text === "is";
}

/**
 * The context that reads the type after "is": the name of the enclosing fn without a return type is its struct inside its own
 * body, so a method can test Wrapper.this is Wrapper.
 */
function withEnclosingType(ctx: Context): Context {
  const enclosing = ctx.enclosing;
  if (enclosing === undefined || ctx.types.has(enclosing.name)) return ctx;

  return { ...ctx, types: new Map(ctx.types).set(enclosing.name, enclosing) };
}

/**
 * Applies one == != or "is" to the left operand, then the next one. "is" takes a type on
 * its right; == and != take an ordering. Operators associate to the left.
 */
function continueEqualityFrom(ctx: Context, left: Parsed<Expr>, operand: OperandParser): Step<Expr> {
  const token = ctx.tokens[left.next];
  if (isIsWord(token) && opensPattern(ctx, left.next + 1)) {
    return parseIsPattern(ctx, left.node, left.next + 1).andThen((test) => continueEqualityFrom(ctx, test, operand));
  }
  if (isIsWord(token)) {
    // The type may be written as a receiver is, such as Wrapper.this or &mut Wrapper.this.
    const typed = withEnclosingType(ctx);
    const type = receiverType(typed, left.next + 1) ?? parseType(typed, left.next + 1);
    return type.andThen((typeValue) => {
      // An is test may name a refinement, such as != 0 in I32 != 0, which then tests the value against it.
      return parseRefinement(typed, typeValue.next, typeValue.node, "the end of the is test", true).andThen((refined) => continueEqualityFrom(ctx, {
        node: { kind: ExprKind.Is, operand: left.node, type: refined.node },
        next: refined.next,
      }, operand));
    });
  }
  if (token?.kind === TokenKind.Operator && EQUALITY_OPERATORS.includes(token.op)) {
    const right = parseOrdering(ctx, left.next + 1, operand);
    return right.andThen((rightValue) => continueEqualityFrom(ctx, {
      node: { kind: ExprKind.Binary, op: token.op, left: left.node, right: rightValue.node },
      next: rightValue.next,
    }, operand));
  }

  return parsed(left.node, left.next);
}

/** Parses == and != over orderings. */
function parseEquality(ctx: Context, pos: number, operand: OperandParser): Step<Expr> {
  return operand(ctx, pos).andThen((first) => continueEquality(ctx, first, operand));
}

/** Continues && after an operand that has already been parsed. */
function continueAnd(ctx: Context, first: Parsed<Expr>, operand: OperandParser): Step<Expr> {
  return continueEquality(ctx, first, operand).andThen((left) => continueLevel(ctx, left, AND_OPERATORS, (inner, at) => parseEquality(inner, at, operand)));
}

/** Parses && over equalities. */
function parseAnd(ctx: Context, pos: number, operand: OperandParser): Step<Expr> {
  return operand(ctx, pos).andThen((first) => continueAnd(ctx, first, operand));
}

/** Continues || after an operand that has already been parsed, which continues every tighter level first. */
export function continueOr(ctx: Context, first: Parsed<Expr>, operand: OperandParser): Step<Expr> {
  return continueAnd(ctx, first, operand).andThen((left) => continueLevel(ctx, left, OR_OPERATORS, (inner, at) => parseAnd(inner, at, operand)));
}
