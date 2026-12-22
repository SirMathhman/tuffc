import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { TokenKind, Operator, type Token } from "../tokenize.ts";
import { ExprKind, StatementKind, type Expr, type Statement } from "../ast.ts";
import {
  RESERVED,
  type Context,
  countStars,
  describe,
  fail,
  malformed,
  parseExpression,
  parsed,
  type Parsed,
  type Step,
} from "../parse-expr.ts";

/** The fix for an assignment statement that is not ended by ";". */
export const STATEMENT_SEMICOLON_FIX = `end the assignment with ";", such as x += 2;`;

/** The fix for a compound assignment used where a value is expected. */
export const COMPOUND_VALUE_FIX = `compound assignments are statements, not values; write x -= 2; on its own line`;

/** Consumes ";" at pos and returns the position after it. */
export function expectSemicolon(
  ctx: Context,
  pos: number,
  fix?: string,
): Result<number, InterpretTuffError> {
  const semi = ctx.tokens[pos];
  if (semi?.kind !== TokenKind.Semicolon) {
    const usedFix = semi?.kind === TokenKind.CompoundAssign ? COMPOUND_VALUE_FIX : fix;
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, semi)}, where ";" is required after the statement`,
        usedFix,
      ),
    );
  }

  return ok(pos + 1);
}


/** True for "=" and for a compound assignment such as "+=". */
export function isAssignOperator(token: Token | undefined): boolean {
  return token?.kind === TokenKind.Equals || token?.kind === TokenKind.CompoundAssign;
}

/** True when a statement that starts at pos is an assignment: NAME = or *NAME =, or either with a compound operator. */
export function isAssignmentStart(ctx: Context, pos: number): boolean {
  const token = ctx.tokens[pos];
  if (token?.kind === TokenKind.Identifier) {
    return isAssignOperator(ctx.tokens[pos + 1]);
  }

  return (
    token?.kind === TokenKind.Operator &&
    token.op === Operator.Times &&
    isAssignOperator(ctx.tokens[pos + countStars(ctx, pos) + 1])
  );
}

/**
 * The value an assignment stores. A compound assignment "x op= e" stores
 * "x op e", so the target is read first. A plain "=" stores e.
 */
function storedValue(operator: Token | undefined, target: Expr, value: Expr): Expr {
  if (operator?.kind === TokenKind.CompoundAssign) {
    return { kind: ExprKind.Binary, op: operator.op, left: target, right: value };
  }

  return value;
}

/** Parses "* NAME = expression ;" or "** NAME = expression ;". The first "*" is at pos. */
export function parseAssignDeref(
  ctx: Context,
  pos: number,
  fix?: string,
): Step<Statement> {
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

  const semi = expectSemicolon(ctx, value.value.next, fix);
  if (!semi.ok) return semi;

  const target: Expr = { kind: ExprKind.Deref, name: nameTok.text, levels };
  return parsed(
    {
      kind: StatementKind.AssignDeref,
      name: nameTok.text,
      levels,
      value: storedValue(ctx.tokens[pos + levels + 1], target, value.value.node),
    },
    semi.value,
  );
}

/** Parses "NAME = expression ;". The name is at pos. */
export function parseAssign(
  ctx: Context,
  pos: number,
  fix?: string,
): Step<Statement> {
  const nameTok = ctx.tokens[pos];
  if (nameTok?.kind !== TokenKind.Identifier || RESERVED.has(nameTok.text)) {
    return fail(
      ctx,
      `${describe(ctx.source, nameTok)}, where a name is required before "="`,
    );
  }

  const value = parseExpression(ctx, pos + 2);
  if (!value.ok) return value;

  const semi = expectSemicolon(ctx, value.value.next, fix);
  if (!semi.ok) return semi;

  const target: Expr = { kind: ExprKind.Identifier, name: nameTok.text };
  return parsed(
    {
      kind: StatementKind.Assign,
      name: nameTok.text,
      value: storedValue(ctx.tokens[pos + 1], target, value.value.node),
    },
    semi.value,
  );
}


/** An indexed target: the name at its root, and the indexes applied to it from the outermost array inward. */
// eslint-disable-next-line functional/type-declaration-immutability -- the index list is built once by the parser and never mutated
interface ElementPath {
  readonly name: string;
  readonly indexes: readonly Expr[];
}

/** The name at the root of an indexed target, and the indexes applied to it. */
function elementPath(node: Expr): ElementPath | undefined {
  if (node.kind === ExprKind.Identifier) return { name: node.name, indexes: [] };
  if (node.kind !== ExprKind.Index) return undefined;

  const inner = elementPath(node.target);
  if (inner === undefined) return undefined;

  return { name: inner.name, indexes: [...inner.indexes, node.index] };
}

/**
 * Parses the rest of NAME[index]... = value ;. The target was parsed up to the
 * "=", so target.next is the position of that "=".
 */
export function parseAssignElement(
  ctx: Context,
  target: Parsed<Expr>,
  fix?: string,
): Step<Statement> {
  const path = elementPath(target.node);
  if (path === undefined) {
    return fail(
      ctx,
      `the target before "=" is not a name followed by [index], where an element of an array is required`,
    );
  }

  const value = parseExpression(ctx, target.next + 1);
  if (!value.ok) return value;

  const semi = expectSemicolon(ctx, value.value.next, fix);
  if (!semi.ok) return semi;

  return parsed(
    {
      kind: StatementKind.AssignElement,
      name: path.name,
      indexes: path.indexes,
      value: value.value.node,
    },
    semi.value,
  );
}
