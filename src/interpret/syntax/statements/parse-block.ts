import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { TokenKind, Operator, type Token } from "../tokenize.ts";
import { ExprKind, StatementKind, type Body, type Expr, type Statement, type TypeExpr } from "../ast.ts";
import { parseType } from "../types/parse-type.ts";
import {
  RESERVED,
  blockNode,
  describe,
  fail,
  malformed,
  parseExpression,
  parseOperand,
  parsed,
  continueExpression,
  type Context,
  type Step,
} from "../parse-expr.ts";
import {
  COMPOUND_VALUE_FIX,
  STATEMENT_SEMICOLON_FIX,
  expectSemicolon,
  isAssignOperator,
  parseAssign,
  parseAssignDeref,
  parseAssignElement,
} from "./parse-assign.ts";
import { parseFn } from "./parse-fn.ts";
import { parseAlias } from "./parse-alias.ts";
import { parseStruct } from "./parse-struct.ts";
import { opensStructLiteral } from "../parse-struct-literal.ts";
import { ifExpression, ifStatement, parseIfParts } from "./parse-if.ts";
import { parseWhile } from "./parse-while.ts";

/** Parses "let [mut] NAME [: TYPE] = expression ;". The "let" is at pos. */
function parseLet(ctx: Context, pos: number): Step<Statement> {
  let p = pos + 1;
  let mutable = false;
  const maybeMut = ctx.tokens[p];
  if (maybeMut?.kind === TokenKind.Identifier && maybeMut.text === "mut") {
    mutable = true;
    p++;
  }

  const nameTok = ctx.tokens[p];
  if (
    nameTok === undefined ||
    nameTok.kind !== TokenKind.Identifier ||
    RESERVED.has(nameTok.text)
  ) {
    return fail(
      ctx,
      `${describe(ctx.source, nameTok)}, where a name is required after "let"`,
    );
  }

  const annotated = ctx.tokens[p + 1]?.kind === TokenKind.Colon ? parseType(ctx, p + 2) : undefined;
  if (annotated !== undefined && !annotated.ok) return annotated;

  const annotation: TypeExpr | undefined = annotated?.ok ? annotated.value.node : undefined;
  const eqPos = annotated?.ok ? annotated.value.next : p + 1;
  const eq = ctx.tokens[eqPos];
  if (eq?.kind !== TokenKind.Equals) {
    return fail(ctx, `${describe(ctx.source, eq)}, where "=" is required`);
  }

  const value = parseExpression(ctx, eqPos + 1);
  if (!value.ok) return value;

  const semi = expectSemicolon(ctx, value.value.next);
  if (!semi.ok) return semi;

  return parsed(
    { kind: StatementKind.Let, name: nameTok.text, mutable, value: value.value.node, annotation },
    semi.value,
  );
}

/**
 * Parses "{ statements final-expression }" used as an operand or a final
 * expression. The opening brace is at pos. A block with no final expression is
 * a block statement, which cannot be an operand.
 */
export function parseBraced(ctx: Context, pos: number): Step<Expr> {
  const opener = ctx.tokens[pos];
  if (opener === undefined) {
    return fail(
      ctx,
      `input ends at index ${ctx.source.length}, where "{" is required`,
    );
  }

  const body = parseBody(ctx, opener, pos + 1, []);
  if (!body.ok) return body;

  const { statements, result } = body.value.node;
  if (result === undefined) {
    return fail(
      ctx,
      `block at index ${opener.index} has no final expression, where a value is required`,
    );
  }

  return parsed(blockNode(statements, result), body.value.next + 1);
}

/**
 * Parses an if that starts a statement. It is a statement when its branches
 * allow, and otherwise the start of an expression that continues like any other.
 */
function parseLeadingIf(
  ctx: Context,
  opener: Token | undefined,
  statements: readonly Statement[],
  pos: number,
): Step<Body> {
  const parts = parseIfParts(ctx, pos, parseBody);
  if (!parts.ok) return parts;

  const statement = ifStatement(parts.value);
  if (statement !== undefined) {
    return parseBody(ctx, opener, parts.value.next, [...statements, statement]);
  }

  const value = ifExpression(ctx, parts.value);
  return finishBody(
    ctx,
    opener,
    statements,
    pos,
    value.ok ? continueExpression(ctx, value.value) : value,
  );
}

/**
 * Parses statements and an optional final expression, up to the "}" of a
 * block (opener set) or the end of input (opener undefined). The returned
 * position is the terminator, not consumed. A block with no final expression
 * is a block statement; a block with one is a block expression, which may be
 * the final expression but never starts a statement.
 */
export function parseBody(
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
): Step<Body> {
  const token = ctx.tokens[pos];
  const atEnd =
    opener === undefined ? token === undefined : token?.kind === TokenKind.CloseBrace;
  if (atEnd) {
    if (statements.length === 0) {
      if (opener !== undefined) {
        return fail(
          ctx,
          `empty braces starting at index ${opener.index}, where an expression is required inside "{}"`,
        );
      }

      return fail(ctx, `input has no expression, where a value is required`);
    }

    return parsed({ statements, result: undefined }, pos);
  }
  if (token === undefined) {
    return fail(
      ctx,
      `input ends at index ${ctx.source.length}, where "}" is required`,
    );
  }
  if (token.kind === TokenKind.Identifier && token.text === "struct") {
    return parseAfterStruct(ctx, opener, pos, statements);
  }
  if (token.kind === TokenKind.Identifier && token.text === "type") {
    return parseAfterAlias(ctx, opener, pos, statements);
  }
  if (token.kind === TokenKind.Identifier && (token.text === "let" || token.text === "fn")) {
    const stmt = token.text === "fn" ? parseFn(ctx, pos) : parseLet(ctx, pos);
    if (!stmt.ok) return stmt;

    return parseBody(ctx, opener, stmt.value.next, [
      ...statements,
      stmt.value.node,
    ]);
  }
  if (token.kind === TokenKind.Identifier && isAssignOperator(ctx.tokens[pos + 1])) {
    const stmt = parseAssign(ctx, pos, STATEMENT_SEMICOLON_FIX);
    if (!stmt.ok) return stmt;

    return parseBody(ctx, opener, stmt.value.next, [
      ...statements,
      stmt.value.node,
    ]);
  }

  const after = ctx.tokens[pos + 1]?.kind;
  if (token.kind === TokenKind.Identifier && (after === TokenKind.OpenBracket || after === TokenKind.Dot)) {
    return parseIndexStart(ctx, opener, statements, pos);
  }
  if (token.kind === TokenKind.Operator && token.op === Operator.Times) {
    return parseDerefStart(ctx, opener, statements, pos);
  }
  if (token.kind === TokenKind.Identifier && token.text === "while") {
    const stmt = parseWhile(ctx, pos, parseBody);
    if (!stmt.ok) return stmt;

    return parseBody(ctx, opener, stmt.value.next, [...statements, stmt.value.node]);
  }
  if (token.kind === TokenKind.Identifier && token.text === "if") {
    return parseLeadingIf(ctx, opener, statements, pos);
  }
  if (token.kind === TokenKind.OpenBrace) {
    const braced = parseBody(ctx, token, pos + 1, []);
    if (!braced.ok) return braced;

    const inner = braced.value.node;
    const end = braced.value.next + 1;
    if (inner.result === undefined) {
      return parseBody(ctx, opener, end, [
        ...statements,
        { kind: StatementKind.Block, statements: inner.statements },
      ]);
    }

    const expr = continueExpression(ctx, {
      node: blockNode(inner.statements, inner.result),
      next: end,
    });
    return finishBody(ctx, opener, statements, pos, expr);
  }

  return finishBody(ctx, opener, statements, pos, parseExpression(ctx, pos));
}

/**
 * Parses a struct declaration and then the rest of the sequence, which can use it. A struct
 * is only a name for a type, so it leaves no statement behind.
 */
function parseAfterStruct(
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
): Step<Body> {
  const declared = parseStruct(ctx, pos);
  if (!declared.ok) return declared;

  const structs = new Map(ctx.structs).set(declared.value.node.name, declared.value.node);

  return parseBody({ ...ctx, structs }, opener, declared.value.next, statements);
}

/**
 * Parses a type alias and then the rest of the sequence, which can use it. An alias leaves no
 * statement behind, like a struct declaration.
 */
function parseAfterAlias(
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
): Step<Body> {
  const declared = parseAlias(ctx, pos);
  if (!declared.ok) return declared;

  const aliases = new Map(ctx.aliases).set(declared.value.node.name, declared.value.node.type);

  return parseBody({ ...ctx, aliases }, opener, declared.value.next, statements);
}

/**
 * Parses a statement that starts with "*": an assignment through a reference when "="
 * follows the operand, otherwise an expression that reads through it.
 */
function parseDerefStart(
  ctx: Context,
  opener: Token | undefined,
  statements: readonly Statement[],
  pos: number,
): Step<Body> {
  const target = parseOperand(ctx, pos);
  if (!target.ok) return target;

  const node = target.value.node;
  if (node.kind !== ExprKind.Deref || !isAssignOperator(ctx.tokens[target.value.next])) {
    return finishBody(ctx, opener, statements, pos, continueExpression(ctx, target.value));
  }

  const stmt = parseAssignDeref(ctx, { node, next: target.value.next }, STATEMENT_SEMICOLON_FIX);
  if (!stmt.ok) return stmt;

  return parseBody(ctx, opener, stmt.value.next, [...statements, stmt.value.node]);
}

/**
 * Parses a statement that starts with NAME[ or NAME.: an assignment to a part when "="
 * follows it, otherwise an expression that reads the part.
 */
function parseIndexStart(
  ctx: Context,
  opener: Token | undefined,
  statements: readonly Statement[],
  pos: number,
): Step<Body> {
  const target = parseExpression(ctx, pos);
  if (!target.ok) return target;
  if (ctx.tokens[target.value.next]?.kind === TokenKind.CompoundAssign) {
    return err(
      malformed(
        ctx.source,
        `found a compound assignment operator at index ${target.value.next}, where "=" is required after ${target.value.node.kind === ExprKind.Field ? "a field" : "an array element"}`,
        "compound assignment works on names only, so write the element as a plain assignment, such as a[0] = a[0] + 1;",
      ),
    );
  }
  if (ctx.tokens[target.value.next]?.kind !== TokenKind.Equals) {
    return finishBody(ctx, opener, statements, pos, target);
  }

  const stmt = parseAssignElement(ctx, target.value, STATEMENT_SEMICOLON_FIX);
  if (!stmt.ok) return stmt;

  return parseBody(ctx, opener, stmt.value.next, [...statements, stmt.value.node]);
}

/**
 * Ends a sequence at an expression that starts at start: a ";" makes it an
 * expression statement, anything else makes it the final expression. An
 * expression with a "{" anywhere in its tokens contains a block expression,
 * and a block expression cannot be a statement, so a ";" after one is
 * malformed. Blocks with no statements are stored as their bare expression,
 * so the tokens are checked rather than the tree.
 */
function finishBody(
  ctx: Context,
  opener: Token | undefined,
  statements: readonly Statement[],
  start: number,
  expr: Step<Expr>,
): Step<Body> {
  if (!expr.ok) return expr;

  const next = ctx.tokens[expr.value.next];
  if (next?.kind === TokenKind.Semicolon) {
    const containsBlock = ctx.tokens
      .slice(start, expr.value.next)
      .some((token, index) => token.kind === TokenKind.OpenBrace && !opensStructLiteral(ctx, start + index));
    if (containsBlock) {
      return err(
        malformed(
          ctx.source,
          `found ";" at index ${next.index}, but a statement cannot contain a block expression`,
          `remove the ";" after the block expression, or use the block as an operand, such as { 1 } * 1`,
        ),
      );
    }

    return parseBody(ctx, opener, expr.value.next + 1, [
      ...statements,
      { kind: StatementKind.Expression, value: expr.value.node },
    ]);
  }
  if (next?.kind === TokenKind.CompoundAssign) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, next)}, where ";" or the end of the block is required`,
        COMPOUND_VALUE_FIX,
      ),
    );
  }
  if (opener !== undefined) {
    if (next?.kind !== TokenKind.CloseBrace) {
      return fail(ctx, `${describe(ctx.source, next)}, where "}" is required`);
    }
  } else if (next !== undefined) {
    return fail(
      ctx,
      `${describe(ctx.source, next)}, where an operator or end of input is required`,
    );
  }

  return parsed({ statements, result: expr.value.node }, expr.value.next);
}
