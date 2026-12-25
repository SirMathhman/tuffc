// Ends a sequence of statements at an expression, which a ";" makes a statement of its own.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err } from "../../diagnostics/result.ts";
import { TokenKind, type Token } from "../base/tokenize.ts";
import { ExprKind, StatementKind, type Body, type Expr, type Statement } from "../base/ast.ts";
import { closingBrace, describe, fail, locateToken, malformed, parsed, type Context, type Step } from "../base/parse-base.ts";
import { opensStructLiteral } from "../forms/parse-struct-literal.ts";
import { COMPOUND_VALUE_FIX } from "./simple/parse-assign.ts";
import { CALLED_PREFIX } from "../forms/parse-call.ts";
import { awaitDot, awaitStatement } from "./declarations/fns/parse-async.ts";

/** Parses the statements from pos, as parseBody does in parse-block.ts. Passed in so the two modules do not import each other. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

/** Whether the tokens from pos to end hold a block expression. */
function holdsBlock(ctx: Context, start: number, end: number): boolean {
  for (let pos = start; pos < end; pos += 1) {
    if (ctx.tokens[pos]?.kind !== TokenKind.OpenBrace || opensStructLiteral(ctx, pos)) continue;

    const bodyEnd = ctx.closureBodies.has(pos) ? closingBrace(ctx.tokens, pos) : undefined;
    if (bodyEnd === undefined) return true;

    pos = bodyEnd;
  }

  return false;
}

/** The error for a statement, from start to its ";" at end, that holds a block expression, or undefined when it holds none. */
export function blockInStatement(ctx: Context, start: number, end: number): InterpretTuffError | undefined {
  if (!holdsBlock(ctx, start, end)) return undefined;

  return malformed(
    ctx.source,
    `found ";" at ${locateToken(ctx, end)}, but a statement cannot contain a block expression`,
    "a block used as a statement is already complete, so a semicolon after it has nothing to end.",
    `remove the ";" after the block expression, or use the block as an operand, such as { 1 } * 1`,
  );
}

/**
 * Ends a sequence at an expression that starts at start: a ";" makes it an
 * expression statement, anything else makes it the final expression. An
 * expression with a "{" anywhere in its tokens contains a block expression,
 * and a block expression cannot be a statement, so a ";" after one is
 * malformed. The braced body of a closure is not a block expression. Blocks
 * with no statements are stored as their bare expression, so the tokens are
 * checked rather than the tree.
 */
export function finishBody(
  ctx: Context,
  opener: Token | undefined,
  statements: readonly Statement[],
  start: number,
  expr: Step<Expr>,
  parseBody: BodyParser,
): Step<Body> {
  return expr.andThen((exprValue) => {
    if (awaitDot(ctx, exprValue) !== undefined) {
      return awaitStatement(ctx, opener, exprValue, undefined).andThen((awaited) => parseBody(ctx, opener, awaited.next, [...statements, ...awaited.node]));
    }

    // The temporaries that hold a called result are lets of this sequence, so that a call that gives Void can be a statement.
    const held = exprValue.node.kind === ExprKind.Block && exprValue.node.statements.every(holdsCalled) ? exprValue.node : undefined;
    const value = held?.result ?? exprValue.node;
    const before = [...statements, ...(held?.statements ?? [])];

    const next = ctx.tokens[exprValue.next];
    if (next?.kind === TokenKind.Semicolon) {
      const refused = blockInStatement(ctx, start, exprValue.next);
      if (refused !== undefined) return err(refused);

      return parseBody(ctx, opener, exprValue.next + 1, [
        ...before,
        { kind: StatementKind.Expression, value },
      ]);
    }
    if (next?.kind === TokenKind.CompoundAssign) {
      return err(
        malformed(
          ctx.source,
          `${describe(ctx.source, next)}, where ";" or the end of the block is required`,
          "a statement must end at a semicolon, or be the final value at the end of the block.",
          COMPOUND_VALUE_FIX,
        ),
      );
    }
    if (opener !== undefined) {
      if (next?.kind !== TokenKind.CloseBrace) {
        return fail(ctx, `${describe(ctx.source, next)}, where "}" is required`, "the block was opened and must close after its final expression.");
      }
    } else if (next !== undefined) {
      return fail(
        ctx,
        `${describe(ctx.source, next)}, where an operator or end of input is required`,
        "two values in a row cannot be read as one expression, so an operator or the end of the input must come between them.",
      );
    }

    return parsed({ statements: before, result: value }, exprValue.next);
  });
}

/** Whether a statement is the temporary of a call on the result of a call. */
function holdsCalled(statement: Statement): boolean {
  return statement.kind === StatementKind.Let && statement.name.startsWith(CALLED_PREFIX);
}
