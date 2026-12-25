import { locate } from "../../diagnostics/locate.ts";
import { CHAR_SUFFIX } from "../nodes/ast-kinds.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { NUMBER_SUFFIXES, Operator, TokenKind, type PathToken, type Token } from "../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Expr, type Statement } from "../base/ast.ts";
import { parseMatch } from "./match/parse-match.ts";
import { opensGenericLiteral, opensStructLiteral, parseGenericLiteral, parseStructLiteral } from "./parse-struct-literal.ts";
import { bareModule, callOnResult, callOnValue, parseMethodCall, parseNamedCall, parsePathValue, parseCallArgument, parseList } from "./parse-call.ts";
import { receiverOperand, typeReceiverOperand } from "./receiver-name.ts";
import {
  describe,
  fail,
  malformed,
  parsed,
  type Context,
  isAlias,
  moduleName,
  RESERVED,
  isFieldName,
  opensAwaitSuffix,
  opensPrefixAwait,
  prefixAwait,
  type Parsed,
  type Step,
} from "../base/parse-base.ts";
import { parseType, receiverType } from "../types/parsing/parse-type.ts";
import { parseRef } from "./parse-ref.ts";
import { placeholderName } from "../nodes/ast-kinds.ts";
import { opensLambda, opensNamedLambda, parseLambda, parseNamedLambda } from "./parse-lambda.ts";
import { opensPattern, parseIsPattern, withTestValue } from "./match/parse-pattern.ts";
import { parseIf } from "./parse-if.ts";
import { parseArray } from "./parse-array.ts";
import { continueOr } from "./operators/logic.ts";
import { contractObjectOperand } from "./parse-contract-object.ts";

export { describe, fail, malformed, parsed, type Context, type Parsed, type Step } from "../base/parse-base.ts";

/** The arguments of a call, where one holding "_" is a closure. */
function parseCallElements(ctx: Context, pos: number): Step<readonly Expr[]> {
  return parseList(ctx, pos, (inner, at) => parseCallArgument(inner, at, parseExpression));
}

/** Words that cannot be used as names. */
export { RESERVED, blockNode, isFieldName } from "../base/parse-base.ts";
import { blockNode, countStars } from "../base/parse-base.ts";
import { parseRefinement } from "../types/parsing/parse-refinement.ts";

/**
 * Parses one operand: a primary value followed by any number of [index] and .field
 * suffixes. A ! before an operand applies to the whole operand, suffixes included.
 */
/** Marks a call parsed after this. as local, so the function must be one of the names a bare this holds. */
function localCall(call: Step<Expr>): Step<Expr> {
  return call.andThen(({ node, next }) => (node.kind !== ExprKind.Call ? call : parsed({ ...node, local: true }, next)));
}

export function parseOperand(ctx: Context, pos: number, suffixes = true): Step<Expr> {
  const first = parsePrimary(ctx, pos, suffixes);
  return suffixes ? first.andThen((operand) => continueAccess(ctx, operand)) : first;
}

/** Continues with each [index] or .field after an operand that has already been parsed. Each applies to what comes before it. */
function continueAccess(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  let node = first.node;
  let next = first.next;
  const holds: Statement[] = [];
  while (ctx.tokens[next]?.kind === TokenKind.OpenBracket || ctx.tokens[next]?.kind === TokenKind.Dot || (ctx.tokens[next]?.kind === TokenKind.OpenParen && node.kind === ExprKind.Call)) {
    if (ctx.tokens[next]?.kind === TokenKind.OpenParen) {
      const failed = callOnResult(ctx, node, next, parseCallElements).match((called) => {
        holds.push(called.node.hold);
        node = called.node.call;
        next = called.next;
        return undefined;
      }, (error) => error);
      if (failed !== undefined) return err(failed);

      continue;
    }

    // Only the statement that ends in this suffix may take it, so it is recorded here and read there.
    if (opensAwaitSuffix(ctx, next)) {
      ctx.suffixAwaits.set(next, node);
      next += 2;
      continue;
    }

    if (ctx.tokens[next]?.kind === TokenKind.Dot) {
      const called = callOnValue(ctx, node, next, parseCallElements);
      if (called !== undefined) {
        const failed = called.match((found) => {
          holds.push(found.node.hold);
          node = found.node.call;
          next = found.next;
          return undefined;
        }, (error) => error);
        if (failed !== undefined) return err(failed);

        continue;
      }

      const name = ctx.tokens[next + 1];
      if (name?.kind !== TokenKind.Identifier || !isFieldName(name.text)) {
        return fail(ctx, `${describe(ctx.source, name)}, where a field name is required after "."`, "a \".\" selects a field, so the parser needs a name for the field to read.");
      }

      node = { kind: ExprKind.Field, target: node, name: name.text };
      next += 2;
      continue;
    }

    const failed = parseIndex(ctx, next + 1).match((index) => {
      const close = ctx.tokens[index.next];
      if (close?.kind !== TokenKind.CloseBracket) {
        return fail<never>(ctx, `${describe(ctx.source, close)}, where "]" is required to close the index`, "the index opened by \"[\" has no matching \"]\" after its expression.").match(() => undefined, (error) => error);
      }

      node = { kind: ExprKind.Index, target: node, index: index.node };
      next = index.next + 1;
      return undefined;
    }, (error) => error);
    if (failed !== undefined) return err(failed);
  }

  return parsed(blockNode(holds, node), next);
}

/** Parses the index of a value, with pos just after "[". A range is not one: only a reference borrows part of an array. */
function parseIndex(ctx: Context, pos: number): Step<Expr> {
  const open = ctx.tokens[pos]?.kind === TokenKind.DotDot;
  const index = open ? undefined : parseExpression(ctx, pos);
  if (index === undefined) return rangeAsIndex(ctx, pos);

  return index.andThen(({ next }) => (ctx.tokens[next]?.kind !== TokenKind.DotDot ? index : rangeAsIndex(ctx, next)));
}

/** The error for a range written where an index is required, with its ".." at pos. */
function rangeAsIndex(ctx: Context, pos: number): Step<Expr> {
  const dots = ctx.tokens[pos];
  return err(malformed(ctx.source, `${describe(ctx.source, dots)}, where an index is required, and a range is not an index`, "a range takes a slice of an array, which is only ever borrowed.", "borrow the slice with &, such as &a[0..2] or &mut a[1..]."));
}

/**
 * Parses an operand that starts with a path. PATH.f(...) on an out module of a namespace calls its out fn, as NAME.f(...) does on
 * a module of the top level. Any other path is a receiver, a member, or a call.
 */
function parsePathOperand(ctx: Context, token: PathToken, pos: number): Step<Expr> {
  const method = ctx.modules.has(token.text) ? parseMethodCall(ctx, token.text, pos, parseCallElements) : undefined;
  if (method !== undefined) return method;

  return typeReceiverOperand(ctx, pos) ?? parsePathValue(ctx, token, pos, { elements: parseCallElements, expression: parseExpression });
}

/**
 * Parses -operand. A negated literal stays a literal, so that -1I32 is still a literal divisor and a literal refinement. Any other
 * operand is 0 - operand, so the proof that a subtraction stays in range also refuses the negation of the smallest value.
 */
function parseNegation(ctx: Context, pos: number): Step<Expr> {
  return parseOperand(ctx, pos + 1).andThen((operand): Step<Expr> => {
    const node = operand.node;
    if (node.kind === ExprKind.Literal) return parsed({ ...node, value: -node.value }, operand.next);

    return parsed({ kind: ExprKind.Binary, op: Operator.Minus, left: { kind: ExprKind.Literal, value: 0n, suffix: "" }, right: node }, operand.next);
  });
}

/** Parses one primary value: a number, a boolean, a name, a parenthesized expression, a braced block, an array, or ! before an operand. */
function parsePrimary(ctx: Context, pos: number, suffixes: boolean): Step<Expr> {
  const token = ctx.tokens[pos];
  if (token === undefined) {
    return fail(ctx, `input ends at ${locate(ctx.source, ctx.source.length)}, where a value is required`, "the expression is unfinished, so the input ends before any value is read.");
  }
  if (token.kind === TokenKind.Ampersand || (token.kind === TokenKind.Operator && token.op === Operator.And)) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, token)}, where a value is required, and a reference cannot be the operand of an operator`,
        "a reference is a whole value, so it cannot be read as the operand of an operator.",
        `write & only where a whole value goes, such as let r = &x; and use references by name. && is one operator, so a reference to a reference is made with two lets.`,
      ),
    );
  }
  if (token.kind === TokenKind.Operator && token.op === Operator.Times) {
    const levels = countStars(ctx, pos);
    const name = ctx.tokens[pos + levels];
    if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
      return fail(ctx, `${describe(ctx.source, name)}, where a name is required after "*"`, "the operator \"*\" reads through a reference, so a name must follow it.");
    }

    // * applies to the operand with its suffixes, so *p.r reads through the reference in the field r.
    const operand = parseOperand(ctx, pos + levels, suffixes);
    return operand.andThen((operandValue) => parsed({ kind: ExprKind.Deref, operand: operandValue.node, levels }, operandValue.next));
  }
  if (token.kind === TokenKind.Operator && token.op === Operator.Minus) return parseNegation(ctx, pos);
  if (token.kind === TokenKind.Not) {
    const operand = parseOperand(ctx, pos + 1);
    return operand.andThen((operandValue) => parsed({ kind: ExprKind.Not, operand: operandValue.node }, operandValue.next));
  }
  if (token.kind === TokenKind.OpenParen) return opensLambda(ctx, pos) ? parseLambda(ctx, pos, parseExpression) : parseParenthesized(ctx, token, pos);
  if (token.kind === TokenKind.OpenBracket) return typeReceiverOperand(ctx, pos) ?? parseArray(ctx, token, pos, parseExpression);
  if (token.kind === TokenKind.OpenBrace) return ctx.parseBlock(ctx, pos);
  if (token.kind === TokenKind.Path) return parsePathOperand(ctx, token, pos);
  if (opensPrefixAwait(ctx, pos)) return prefixAwait(ctx, pos);
  if (opensNamedLambda(ctx, pos)) return parseNamedLambda(ctx, pos, parseExpression);
  if (token.kind === TokenKind.Identifier) {
    // A "_" value is a parameter of the call argument that holds it, read under a name no source can write.
    const word = token.text === "_" ? placeholderName(pos) : token.text;
    if (token.text === "if") return parseIf(ctx, pos, { operand: parseOperand, valueOperand: parseValueOperand, expression: parseExpression });
    if (token.text === "match") return parseMatch(ctx, pos, { operand: parseOperand, expression: parseExpression });
    if (token.text === "true" || token.text === "false") {
      return parsed({ kind: ExprKind.Boolean, value: token.text === "true" }, pos + 1);
    }

    // this.name reads the name as an ordinary identifier, so this.name is the same value as name.
    // A bare this is the struct of the names in scope.
    const field = ctx.tokens[pos + 2];
    if (token.text === "this" && ctx.tokens[pos + 1]?.kind === TokenKind.Dot && field?.kind === TokenKind.Identifier && !RESERVED.has(field.text)) {
      const call = parseNamedCall(ctx, field.text, pos + 2, parseCallElements);
      if (call !== undefined) return localCall(call);

      return parsed({ kind: ExprKind.Identifier, name: field.text, alias: isAlias(ctx, field.text), local: true }, pos + 3);
    }
    if (token.text === "this") return parsed({ kind: ExprKind.ThisScope }, pos + 1);

    const receiver = contractObjectOperand(ctx, pos, parseExpression) ?? typeReceiverOperand(ctx, pos) ?? receiverOperand(ctx, word, pos);
    if (receiver !== undefined) return receiver;

    // NAME.f(...) calls the out fn f of the struct that NAME holds. A dot not followed by a call reads a field.
    if (!RESERVED.has(word)) {
      const method = parseMethodCall(ctx, word, pos, parseCallElements);
      if (method !== undefined) return method;
    }

    const bare = bareModule(ctx, token, pos);
    if (bare !== undefined) return bare;

    if (RESERVED.has(word)) {
      return fail(
        ctx,
        `found reserved word "${word}" at ${locate(ctx.source, token.index)}, where a number or name is required`,
        "a reserved word is a keyword, not a value, so it cannot be read as one.",
      );
    }

    if (opensGenericLiteral(ctx, pos + 1)) return parseGenericLiteral(ctx, word, pos, parseExpression);
    if (opensStructLiteral(ctx, pos + 1)) return parseStructLiteral(ctx, word, pos, parseExpression);

    const call = parseNamedCall(ctx, word, pos, parseCallElements);
    if (call !== undefined) return call;

    return parsed({ kind: ExprKind.Identifier, name: word, alias: isAlias(ctx, word) }, pos + 1);
  }

  return parseLiteral(ctx, token, pos);
}

/** Parses a number, a quoted character, or a quoted string. */
function parseLiteral(ctx: Context, token: Token, pos: number): Step<Expr> {
  if (token.kind === TokenKind.Char) return parsed({ kind: ExprKind.Literal, value: token.value, suffix: CHAR_SUFFIX }, pos + 1);
  if (token.kind === TokenKind.Text) return parsed({ kind: ExprKind.Text, bytes: token.bytes }, pos + 1);
  if (token.kind !== TokenKind.Number) {
    return fail(
      ctx,
      `found ${JSON.stringify(ctx.source.charAt(token.index))} at ${locate(ctx.source, token.index)}, where a value is required`,
      "only a number, a name, a boolean, a bracket, or a parenthesis can start a value.",
    );
  }

  const suffix = NUMBER_SUFFIXES.find((candidate) => token.text.endsWith(candidate)) ?? "";
  const digits = token.text.slice(0, token.text.length - suffix.length);
  return parsed({ kind: ExprKind.Literal, value: BigInt(digits), suffix }, pos + 1);
}

/**
 * Parses an operand where a whole value is expected: a reference such as &x, or else an
 * operand. No operator can follow a reference, so & is not allowed inside an expression.
 */
export function parseValueOperand(ctx: Context, pos: number): Step<Expr> {
  if (ctx.tokens[pos]?.kind === TokenKind.Ampersand) return parseRef(ctx, pos, RESERVED, parseExpression);

  return parseOperand(ctx, pos);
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
      `empty parentheses starting at ${locate(ctx.source, opener.index)}, where a value is required inside "()"`,
      "a parenthesized expression holds a value, and nothing is between the parentheses.",
    );
  }

  return parseExpression(ctx, start).andThen((inner) => {
    const close = ctx.tokens[inner.next];
    if (close?.kind !== TokenKind.CloseParen) {
      return fail(ctx, `${describe(ctx.source, close)}, where ")" is required`, "the parenthesis opened here has no matching closing parenthesis.");
    }

    return parsed(inner.node, inner.next + 1);
  });
}

/** Parses "if operand operand else operand". The "if" is at pos. */
/** Parses a whole expression. || binds loosest. */
export function parseExpression(ctx: Context, pos: number): Step<Expr> {
  if (ctx.tokens[pos]?.kind === TokenKind.Ampersand) return parseRef(ctx, pos, RESERVED, parseExpression);

  return parseOperand(ctx, pos).andThen((first) => continueExpression(ctx, first));
}

/** Continues an expression after an operand that has already been parsed. */
export function continueExpression(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  return continueOr(ctx, first, parseOperand);
}

