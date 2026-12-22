import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { NUMBER_SUFFIXES, Operator, TokenKind, type PathToken, type Token } from "./tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Expr, type Statement } from "./ast.ts";
import { parseMatch } from "./forms/parse-match.ts";
import { opensGenericLiteral, opensStructLiteral, parseGenericLiteral, parseStructLiteral } from "./forms/parse-struct-literal.ts";
import { bareModule, callOnValue, parseMethodCall, parseNamedCall, parsePathValue, parseCallArgument, parseList } from "./forms/parse-call.ts";
import { receiverOperand, typeReceiverOperand } from "./forms/receiver-name.ts";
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
  type Parsed,
  type Step,
} from "./parse-base.ts";
import { parseType, receiverType } from "./types/parse-type.ts";
import { parseRef } from "./forms/parse-ref.ts";
import { placeholderName } from "./ast-kinds.ts";
import { opensLambda, opensNamedLambda, parseLambda, parseNamedLambda } from "./forms/parse-lambda.ts";
import { opensPattern, parseIsPattern, withTestValue } from "./forms/parse-pattern.ts";
import { parseIf } from "./forms/parse-if.ts";

export { describe, fail, malformed, parsed, type Context, type Parsed, type Step } from "./parse-base.ts";

/** The arguments of a call, where one holding "_" is a closure. */
function parseCallElements(ctx: Context, pos: number): Step<readonly Expr[]> {
  return parseList(ctx, pos, (inner, at) => parseCallArgument(inner, at, parseExpression));
}

/** Words that cannot be used as names. */
export { RESERVED, blockNode, isFieldName } from "./parse-base.ts";
import { blockNode, countStars } from "./parse-base.ts";

/**
 * Parses one operand: a primary value followed by any number of [index] and .field
 * suffixes. A ! before an operand applies to the whole operand, suffixes included.
 */
/** Marks a call parsed after this. as local, so the function must be one of the names a bare this holds. */
function localCall(call: Step<Expr>): Step<Expr> {
  if (!call.ok || call.value.node.kind !== ExprKind.Call) return call;

  return parsed({ ...call.value.node, local: true }, call.value.next);
}

export function parseOperand(ctx: Context, pos: number, suffixes = true): Step<Expr> {
  const first = parsePrimary(ctx, pos, suffixes);
  if (!first.ok || !suffixes) return first;

  return continueAccess(ctx, first.value);
}

/** Continues with each [index] or .field after an operand that has already been parsed. Each applies to what comes before it. */
function continueAccess(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  let node = first.node;
  let next = first.next;
  const holds: Statement[] = [];
  while (ctx.tokens[next]?.kind === TokenKind.OpenBracket || ctx.tokens[next]?.kind === TokenKind.Dot) {
    if (ctx.tokens[next]?.kind === TokenKind.Dot) {
      const called = callOnValue(ctx, node, next, parseCallElements);
      if (called !== undefined) {
        if (!called.ok) return called;

        holds.push(called.value.node.hold);
        node = called.value.node.call;
        next = called.value.next;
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

    const index = parseExpression(ctx, next + 1);
    if (!index.ok) return index;

    const close = ctx.tokens[index.value.next];
    if (close?.kind !== TokenKind.CloseBracket) {
      return fail(ctx, `${describe(ctx.source, close)}, where "]" is required to close the index`, "the index opened by \"[\" has no matching \"]\" after its expression.");
    }

    node = { kind: ExprKind.Index, target: node, index: index.value.node };
    next = index.value.next + 1;
  }

  return parsed(blockNode(holds, node), next);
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

/** Parses one primary value: a number, a boolean, a name, a parenthesized expression, a braced block, an array, or ! before an operand. */
function parsePrimary(ctx: Context, pos: number, suffixes: boolean): Step<Expr> {
  const token = ctx.tokens[pos];
  if (token === undefined) {
    return fail(ctx, `input ends at index ${ctx.source.length}, where a value is required`, "the expression is unfinished, so the input ends before any value is read.");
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
    if (!operand.ok) return operand;

    return parsed({ kind: ExprKind.Deref, operand: operand.value.node, levels }, operand.value.next);
  }
  if (token.kind === TokenKind.Not) {
    const operand = parseOperand(ctx, pos + 1);
    if (!operand.ok) return operand;

    return parsed({ kind: ExprKind.Not, operand: operand.value.node }, operand.value.next);
  }
  if (token.kind === TokenKind.OpenParen) return opensLambda(ctx, pos) ? parseLambda(ctx, pos, parseExpression) : parseParenthesized(ctx, token, pos);
  if (token.kind === TokenKind.OpenBracket) return typeReceiverOperand(ctx, pos) ?? parseArray(ctx, token, pos);
  if (token.kind === TokenKind.OpenBrace) return ctx.parseBlock(ctx, pos);
  if (token.kind === TokenKind.Path) return parsePathOperand(ctx, token, pos);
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

    const receiver = typeReceiverOperand(ctx, pos) ?? receiverOperand(ctx, word, pos);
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
        `found reserved word "${word}" at index ${token.index}, where a number or name is required`,
        "a reserved word is a keyword, not a value, so it cannot be read as one.",
      );
    }

    if (opensGenericLiteral(ctx, pos + 1)) return parseGenericLiteral(ctx, word, pos, parseExpression);
    if (opensStructLiteral(ctx, pos + 1)) return parseStructLiteral(ctx, word, pos, parseExpression);

    const call = parseNamedCall(ctx, word, pos, parseCallElements);
    if (call !== undefined) return call;

    return parsed({ kind: ExprKind.Identifier, name: word, alias: isAlias(ctx, word) }, pos + 1);
  }
  if (token.kind !== TokenKind.Number) {
    return fail(
      ctx,
      `found ${JSON.stringify(ctx.source.charAt(token.index))} at index ${token.index}, where a value is required`,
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

/** Parses "[ element, ... ]". The opening bracket is at pos. */
function parseArray(ctx: Context, opener: Token, pos: number): Step<Expr> {
  if (ctx.tokens[pos + 1]?.kind === TokenKind.CloseBracket) {
    return fail(
      ctx,
      `empty brackets starting at index ${opener.index}, where an array needs at least one element inside "[]"`,
      "an array holds at least one element, and nothing is between the brackets.",
    );
  }

  const first = parseExpression(ctx, pos + 1);
  if (!first.ok) return first;
  if (ctx.tokens[first.value.next]?.kind === TokenKind.Semicolon) return parseRepeat(ctx, first.value.node, first.value.next + 1);

  const elements = parseList(ctx, pos + 1, parseExpression);
  if (!elements.ok) return elements;

  const close = ctx.tokens[elements.value.next];
  if (close?.kind !== TokenKind.CloseBracket) {
    return fail(ctx, `${describe(ctx.source, close)}, where "," or "]" is required after an array element`, "the array has no comma or closing bracket after this element.");
  }

  return parsed(
    { kind: ExprKind.Array, elements: elements.value.node },
    elements.value.next + 1,
  );
}

/** Parses the "length ]" of [value; length], at pos. */
function parseRepeat(ctx: Context, value: Expr, pos: number): Step<Expr> {
  const token = ctx.tokens[pos];
  const param = token?.kind === TokenKind.Identifier ? ctx.types.get(token.text) : undefined;
  const named = param?.kind === TypeKind.Param && param.bound === "USize" ? param.name : undefined;
  const count = token?.kind === TokenKind.Number && /^[0-9]+$/.test(token.text) ? BigInt(token.text) : 0n;
  if (named === undefined && count === 0n) {
    return fail(ctx, `${describe(ctx.source, token)}, where the length of a repeated array is required`, "the length of [value; length] is a number of at least 1 or a length parameter, such as [0; 3], so that it is part of the array's type.");
  }
  if (ctx.tokens[pos + 1]?.kind !== TokenKind.CloseBracket) {
    return fail(ctx, `${describe(ctx.source, ctx.tokens[pos + 1])}, where "]" is required after the length of a repeated array`, "the bracket opened for this array has no matching closing bracket.");
  }

  return parsed({ kind: ExprKind.Array, elements: [value], repeat: { count, param: named } }, pos + 2);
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
      "a parenthesized expression holds a value, and nothing is between the parentheses.",
    );
  }

  const inner = parseExpression(ctx, start);
  if (!inner.ok) return inner;

  const close = ctx.tokens[inner.value.next];
  if (close?.kind !== TokenKind.CloseParen) {
    return fail(ctx, `${describe(ctx.source, close)}, where ")" is required`, "the parenthesis opened here has no matching closing parenthesis.");
  }

  return parsed(inner.value.node, inner.value.next + 1);
}

/** Parses "if operand operand else operand". The "if" is at pos. */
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

/** Continues == != and "is" after an operand that has already been parsed. */
function continueEquality(ctx: Context, first: Parsed<Expr>): Step<Expr> {
  const left = continueOrdering(ctx, first);
  if (!left.ok) return left;

  return continueEqualityFrom(ctx, left.value);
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
function continueEqualityFrom(ctx: Context, left: Parsed<Expr>): Step<Expr> {
  const token = ctx.tokens[left.next];
  if (isIsWord(token) && opensPattern(ctx, left.next + 1)) {
    const test = parseIsPattern(ctx, left.node, left.next + 1);
    if (!test.ok) return test;

    return continueEqualityFrom(ctx, test.value);
  }
  if (isIsWord(token)) {
    // The type may be written as a receiver is, such as Wrapper.this or &mut Wrapper.this.
    const typed = withEnclosingType(ctx);
    const type = receiverType(typed, left.next + 1) ?? parseType(typed, left.next + 1);
    if (!type.ok) return type;

    return continueEqualityFrom(ctx, {
      node: { kind: ExprKind.Is, operand: left.node, type: type.value.node },
      next: type.value.next,
    });
  }
  if (token?.kind === TokenKind.Operator && EQUALITY_OPERATORS.includes(token.op)) {
    const right = parseOrdering(ctx, left.next + 1);
    if (!right.ok) return right;

    return continueEqualityFrom(ctx, {
      node: { kind: ExprKind.Binary, op: token.op, left: left.node, right: right.value.node },
      next: right.value.next,
    });
  }

  return parsed(left.node, left.next);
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
  if (ctx.tokens[pos]?.kind === TokenKind.Ampersand) return parseRef(ctx, pos, RESERVED, parseExpression);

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

