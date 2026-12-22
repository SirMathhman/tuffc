import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TokenKind, Operator, type Token } from "./tokenize.ts";
import { ExprKind, StatementKind, type Expr, type IfStatement, type Statement } from "./ast.ts";
import {
  RESERVED,
  countStars,
  describe,
  fail,
  malformed,
  parseExpression,
  parseOperand,
  parsed,
  continueExpression,
  type Context,
  type Parsed,
  type Step,
} from "./parse-expr.ts";

/** Consumes ";" at pos and returns the position after it. */
function expectSemicolon(
  ctx: Context,
  pos: number,
): Result<number, InterpretTuffError> {
  const semi = ctx.tokens[pos];
  if (semi?.kind !== TokenKind.Semicolon) {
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

  const eq = ctx.tokens[p + 1];
  if (eq?.kind !== TokenKind.Equals) {
    return fail(ctx, `${describe(ctx.source, eq)}, where "=" is required`);
  }

  if (ctx.tokens[p + 2]?.kind === TokenKind.Ampersand) {
    return parseRefInitializer(ctx, p + 2, nameTok.text, mutable);
  }

  const value = parseExpression(ctx, p + 2);
  if (!value.ok) return value;

  const semi = expectSemicolon(ctx, value.value.next);
  if (!semi.ok) return semi;

  return parsed(
    { kind: StatementKind.Let, name: nameTok.text, mutable, value: value.value.node },
    semi.value,
  );
}

/**
 * Parses "& [mut] TARGET ;" after the "=" of a let. The "&" is at amp, and the
 * reference is the whole initializer, so nothing else may follow it.
 */
function parseRefInitializer(
  ctx: Context,
  amp: number,
  name: string,
  mutable: boolean,
): Step<Statement> {
  let p = amp + 1;
  let writable = false;
  const maybeMut = ctx.tokens[p];
  if (maybeMut?.kind === TokenKind.Identifier && maybeMut.text === "mut") {
    writable = true;
    p++;
  }

  const target = ctx.tokens[p];
  if (target?.kind !== TokenKind.Identifier || RESERVED.has(target.text)) {
    return fail(
      ctx,
      `${describe(ctx.source, target)}, where a name is required after "&"`,
    );
  }

  const semi = expectSemicolon(ctx, p + 1);
  if (!semi.ok) return semi;

  return parsed(
    { kind: StatementKind.LetRef, name, mutable, target: target.text, writable },
    semi.value,
  );
}

/** Parses "* NAME = expression ;" or "** NAME = expression ;". The first "*" is at pos. */
function parseAssignDeref(ctx: Context, pos: number): Step<Statement> {
  const levels = countStars(ctx, pos);
  const nameTok = ctx.tokens[pos + levels];
  if (nameTok?.kind !== TokenKind.Identifier || RESERVED.has(nameTok.text)) {
    return fail(
      ctx,
      `${describe(ctx.source, nameTok)}, where a name is required after "*"`,
    );
  }

  const value = parseExpression(ctx, pos + levels + 2);
  if (!value.ok) return value;

  const semi = expectSemicolon(ctx, value.value.next);
  if (!semi.ok) return semi;

  return parsed(
    {
      kind: StatementKind.AssignDeref,
      name: nameTok.text,
      levels,
      value: value.value.node,
    },
    semi.value,
  );
}

/** Parses "NAME = expression ;". The name is at pos. */
function parseAssign(ctx: Context, pos: number): Step<Statement> {
  const nameTok = ctx.tokens[pos];
  if (nameTok?.kind !== TokenKind.Identifier || RESERVED.has(nameTok.text)) {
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
    { kind: StatementKind.Assign, name: nameTok.text, value: value.value.node },
    semi.value,
  );
}

/** True when a statement that starts at pos is an assignment: NAME = or *NAME =. */
function isAssignmentStart(ctx: Context, pos: number): boolean {
  const token = ctx.tokens[pos];
  if (token?.kind === TokenKind.Identifier) {
    return ctx.tokens[pos + 1]?.kind === TokenKind.Equals;
  }

  return (
    token?.kind === TokenKind.Operator &&
    token.op === Operator.Times &&
    ctx.tokens[pos + countStars(ctx, pos) + 1]?.kind === TokenKind.Equals
  );
}

/**
 * Parses one branch of a statement if: a braced block with no final expression,
 * or one assignment. Returns undefined when the branch is neither, so the if is
 * parsed as an expression instead. The branch starts at pos.
 */
function parseStatementBranch(
  ctx: Context,
  pos: number,
): Result<Parsed<readonly Statement[]> | undefined, InterpretTuffError> {
  const token = ctx.tokens[pos];
  if (token?.kind === TokenKind.OpenBrace) {
    const body = parseBody(ctx, token, pos + 1, []);
    if (!body.ok) return body;
    if (body.value.node.result !== undefined) return ok(undefined);

    return ok({ node: body.value.node.statements, next: body.value.next + 1 });
  }
  if (!isAssignmentStart(ctx, pos)) return ok(undefined);

  const stmt =
    token?.kind === TokenKind.Operator
      ? parseAssignDeref(ctx, pos)
      : parseAssign(ctx, pos);
  if (!stmt.ok) return stmt;

  return ok({ node: [stmt.value.node], next: stmt.value.next });
}

/**
 * Parses the statement form of if: "if operand branch [else branch]". The "if"
 * is at pos. Returns undefined when a branch has a value or is not a statement,
 * so the caller parses the if as an expression.
 */
function parseIfStatement(ctx: Context, pos: number): Step<Statement> | undefined {
  const condition = parseOperand(ctx, pos + 1);
  if (!condition.ok) return condition;

  const thenBranch = parseStatementBranch(ctx, condition.value.next);
  if (!thenBranch.ok) return thenBranch;
  if (thenBranch.value === undefined) return undefined;

  const afterThen = thenBranch.value.next;
  const elseWord = ctx.tokens[afterThen];
  if (elseWord?.kind !== TokenKind.Identifier || elseWord.text !== "else") {
    return parsed(
      {
        kind: StatementKind.If,
        condition: condition.value.node,
        thenBranch: thenBranch.value.node,
        elseBranch: undefined,
      },
      afterThen,
    );
  }

  const elseBranch = parseStatementBranch(ctx, afterThen + 1);
  if (!elseBranch.ok) return elseBranch;
  if (elseBranch.value === undefined) return undefined;

  const ifStatement: IfStatement = {
    kind: StatementKind.If,
    condition: condition.value.node,
    thenBranch: thenBranch.value.node,
    elseBranch: elseBranch.value.node,
  };
  return parsed(ifStatement, elseBranch.value.next);
}

/** A sequence of statements and the final expression that ends it, if any. */
// eslint-disable-next-line functional/type-declaration-immutability -- the body lists are built once by the parser and never mutated
export interface Body {
  readonly statements: readonly Statement[];
  /** Absent when the sequence ends in a statement. */
  readonly result: Expr | undefined;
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
  if (token.kind === TokenKind.Identifier && token.text === "let") {
    const stmt = parseLet(ctx, pos);
    if (!stmt.ok) return stmt;

    return parseBody(ctx, opener, stmt.value.next, [
      ...statements,
      stmt.value.node,
    ]);
  }
  if (token.kind === TokenKind.Identifier && ctx.tokens[pos + 1]?.kind === TokenKind.Equals) {
    const stmt = parseAssign(ctx, pos);
    if (!stmt.ok) return stmt;

    return parseBody(ctx, opener, stmt.value.next, [
      ...statements,
      stmt.value.node,
    ]);
  }
  if (
    token.kind === TokenKind.Operator &&
    token.op === Operator.Times &&
    ctx.tokens[pos + countStars(ctx, pos) + 1]?.kind === TokenKind.Equals
  ) {
    const stmt = parseAssignDeref(ctx, pos);
    if (!stmt.ok) return stmt;

    return parseBody(ctx, opener, stmt.value.next, [
      ...statements,
      stmt.value.node,
    ]);
  }
  if (token.kind === TokenKind.Identifier && token.text === "if") {
    const stmt = parseIfStatement(ctx, pos);
    if (stmt !== undefined) {
      if (!stmt.ok) return stmt;

      return parseBody(ctx, opener, stmt.value.next, [
        ...statements,
        stmt.value.node,
      ]);
    }
  }
  if (token.kind === TokenKind.OpenBrace) {
    const braced = parseBody(ctx, token, pos + 1, []);
    if (!braced.ok) return braced;

    const inner = braced.value.node;
    const after = braced.value.next + 1;
    if (inner.result === undefined) {
      return parseBody(ctx, opener, after, [
        ...statements,
        { kind: StatementKind.Block, statements: inner.statements },
      ]);
    }

    const expr = continueExpression(ctx, {
      node: blockNode(inner.statements, inner.result),
      next: after,
    });
    return finishBody(ctx, opener, statements, pos, expr);
  }

  return finishBody(ctx, opener, statements, pos, parseExpression(ctx, pos));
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
      .some((token) => token.kind === TokenKind.OpenBrace);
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
