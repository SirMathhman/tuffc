import { locate } from "../../diagnostics/locate.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TokenKind, Operator, type Token } from "../base/tokenize.ts";
import {
  ExprKind,
  StatementKind,
  type Body,
  type Expr,
  type IfStatement,
  type Statement,
} from "../base/ast.ts";
import { blockNode, describe, malformed, parseExpression, parseOperand, parseValueOperand, parsed, continueExpression, type Context, type Parsed, type Step } from "../forms/parse-expr.ts";
import { compoundTargetError, isAssignOperator, parseAssign, parseAssignDeref, parseAssignElement } from "./simple/parse-assign.ts";
import { blockInStatement } from "./finish-body.ts";
import { parseIfHead } from "../forms/parse-if.ts";
import { parseYield } from "./simple/parse-yield.ts";
import { opensLoopExit, parseLoopExit } from "./simple/parse-loop-exit.ts";
import { parseReturn } from "./simple/parse-return.ts";
import { withTestBinding, withTestValue } from "../forms/match/parse-pattern.ts";

/** Parses a braced body after its opening brace, as parseBody does in parse-block.ts. */
export type BlockParser = (
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
) => Step<Body>;

/** Replaces the default fix when a bare branch assignment has no ";". */
const BRANCH_SEMICOLON_FIX = `put ";" after the assignment in a bare branch, as in if (c) x = 2; else x = 3;`;

/** How one branch of an if was written. */
enum BranchKind {
  Block = "block",
  Statement = "statement",
  Value = "value",
}

/** A braced branch. The body holds its statements and, if it has one, its final expression. */
interface BlockBranch {
  readonly kind: BranchKind.Block;
  readonly index: number;
  readonly body: Body;
  readonly next: number;
}

/** A bare branch that is one statement: an assignment, a yield, a return, or, in an if that starts a statement, an expression ended by ";". */
interface StatementBranch {
  readonly kind: BranchKind.Statement;
  readonly index: number;
  readonly stmt: Statement;
  readonly next: number;
}

/** A bare branch that is one operand. */
interface ValueBranch {
  readonly kind: BranchKind.Value;
  readonly index: number;
  readonly expr: Expr;
  readonly next: number;
}

/** One parsed branch of an if. Each token is parsed once, whichever form the if takes. */
type Branch = BlockBranch | StatementBranch | ValueBranch;

/** Parses one branch of an if that starts at pos. When statement is set, an expression followed by ";" is a statement. */
function parseBranch(
  ctx: Context,
  pos: number,
  parseBlockBody: BlockParser,
  statement: boolean,
  whole = false,
): Result<Branch, InterpretTuffError> {
  const token = ctx.tokens[pos];
  if (token?.kind === TokenKind.OpenBrace && ctx.tokens[pos + 1]?.kind === TokenKind.CloseBrace) {
    return ok({
      kind: BranchKind.Block,
      index: token.index,
      body: { statements: [], result: undefined },
      next: pos + 2,
    });
  }
  if (token?.kind === TokenKind.OpenBrace) {
    const body = parseBlockBody(ctx, token, pos + 1, []);
    return body.map((bodyValue) => ({
      kind: BranchKind.Block,
      index: token.index,
      body: bodyValue.node,
      next: bodyValue.next + 1,
    }));
  }
  if (statement && token?.kind === TokenKind.Identifier && token.text === "if") return parseNestedIf(ctx, pos, parseBlockBody, whole);
  if (token?.kind === TokenKind.Identifier && token.text === "yield") {
    const stmt = parseYield(ctx, pos);
    return stmt.map((stmtValue) => ({ kind: BranchKind.Statement, index: token.index, stmt: stmtValue.node, next: stmtValue.next }));
  }
  if (token?.kind === TokenKind.Identifier && token.text === "return") {
    const stmt = parseReturn(ctx, pos);
    return stmt.map((stmtValue) => ({ kind: BranchKind.Statement, index: token.index, stmt: stmtValue.node, next: stmtValue.next }));
  }
  if (token !== undefined && opensLoopExit(ctx, pos)) {
    const stmt = parseLoopExit(ctx, pos);
    return stmt.map((stmtValue) => ({ kind: BranchKind.Statement, index: token.index, stmt: stmtValue.node, next: stmtValue.next }));
  }
  if (token?.kind === TokenKind.Identifier && isAssignOperator(ctx.tokens[pos + 1])) {
    const stmt = parseAssign(ctx, pos, BRANCH_SEMICOLON_FIX);
    return stmt.map((stmtValue) => ({
      kind: BranchKind.Statement,
      index: token?.index ?? ctx.source.length,
      stmt: stmtValue.node,
      next: stmtValue.next,
    }));
  }

  const expr = (whole ? parseExpression : parseValueOperand)(ctx, pos);
  return expr.andThen((exprValue) => {
    const node = exprValue.node;
    if (node.kind === ExprKind.Deref && isAssignOperator(ctx.tokens[exprValue.next])) {
      const stmt = parseAssignDeref(ctx, { node, next: exprValue.next }, BRANCH_SEMICOLON_FIX);
      return stmt.map((stmtValue) => ({
        kind: BranchKind.Statement,
        index: token?.index ?? ctx.source.length,
        stmt: stmtValue.node,
        next: stmtValue.next,
      }));
    }

    if ((exprValue.node.kind === ExprKind.Index || exprValue.node.kind === ExprKind.Field) && ctx.tokens[exprValue.next]?.kind === TokenKind.Equals) {
      const stmt = parseAssignElement(ctx, exprValue, BRANCH_SEMICOLON_FIX);
      return stmt.map((stmtValue) => ({
        kind: BranchKind.Statement,
        index: token?.index ?? ctx.source.length,
        stmt: stmtValue.node,
        next: stmtValue.next,
      }));
    }

    if (statement && ctx.tokens[exprValue.next]?.kind === TokenKind.Semicolon) return expressionBranch(ctx, pos, exprValue);

    return ok({
      kind: BranchKind.Value,
      index: token?.index ?? ctx.source.length,
      expr: exprValue.node,
      next: exprValue.next,
    });
  });
}

/** A bare branch that is the expression parsed from pos and ended by the ";" after it. */
function expressionBranch(ctx: Context, pos: number, expr: Parsed<Expr>): Result<Branch, InterpretTuffError> {
  const refused = blockInStatement(ctx, pos, expr.next);
  if (refused !== undefined) return err(refused);

  return ok({
    kind: BranchKind.Statement,
    index: ctx.tokens[pos]?.index ?? ctx.source.length,
    stmt: { kind: StatementKind.Expression, value: expr.node },
    next: expr.next + 1,
  });
}

/**
 * Parses a branch that is itself an if, in an if that starts a statement: a statement if, as in an else if chain, or an
 * if-expression, which a ";" makes a statement.
 */
function parseNestedIf(ctx: Context, pos: number, parseBlockBody: BlockParser, whole: boolean): Result<Branch, InterpretTuffError> {
  return parseIfParts(ctx, pos, parseBlockBody, true).andThen((parts) => {
    const index = ctx.tokens[pos]?.index ?? ctx.source.length;
    const statement = ifStatement(parts);
    if (statement !== undefined) return ok({ kind: BranchKind.Statement, index, stmt: statement, next: parts.next });

    const value = ifExpression(ctx, parts, true);
    return value.andThen((valueValue) => {
      return continueExpression(ctx, valueValue).andThen((continued) => {
        if (ctx.tokens[continued.next]?.kind === TokenKind.Semicolon) return expressionBranch(ctx, pos, continued);

        // Without a ";" the branch is a value, which ends where a branch of its kind ends.
        const taken = whole ? continued : valueValue;
        return ok({ kind: BranchKind.Value, index, expr: taken.node, next: taken.next });
      });
    });
  });
}

/** The parts of an if, each parsed once. next is the position after its last branch. */
interface IfParts {
  readonly condition: Expr;
  readonly thenBranch: Branch;
  readonly elseBranch: Branch | undefined;
  readonly next: number;
}

/**
 * Parses "if operand branch [else branch]" that starts at pos. Both forms are built from these parts. leading is set for an if
 * that starts a statement. Its else branch may end in ";" only when its then branch is a statement: otherwise the ";" ends the
 * whole if-expression.
 */
export function parseIfParts(ctx: Context, pos: number, parseBlockBody: BlockParser, leading = false): Result<IfParts, InterpretTuffError> {
  return parseIfHead(ctx, pos, parseOperand, (at, wrapped) => parseBranch(ctx, at, parseBlockBody, leading, wrapped)).andThen(({ condition, thenBranch }): Result<IfParts, InterpretTuffError> => {
    const elseWord = ctx.tokens[thenBranch.next];
    if (elseWord?.kind !== TokenKind.Identifier || elseWord.text !== "else") {
      return ok({
        condition,
        thenBranch,
        elseBranch: undefined,
        next: thenBranch.next,
      });
    }

    const elseBranch = parseBranch(ctx, thenBranch.next + 1, parseBlockBody, leading && statementsOf(thenBranch) !== undefined);
    return elseBranch.map((elseBranchValue) => ({
      condition,
      thenBranch,
      elseBranch: elseBranchValue,
      next: elseBranchValue.next,
    }));
  });
}

/** The statements of a branch that is a statement, or undefined when it has a value. */
function statementsOf(branch: Branch): readonly Statement[] | undefined {
  if (branch.kind === BranchKind.Statement) return [branch.stmt];
  if (branch.kind === BranchKind.Block && branch.body.result === undefined) {
    return branch.body.statements;
  }

  return undefined;
}

/** The statement form of an if, or undefined when a branch has a value, so the if is an expression. */
export function ifStatement(parts: IfParts): IfStatement | undefined {
  const thenStatements = statementsOf(parts.thenBranch);
  if (thenStatements === undefined) return undefined;
  if (parts.elseBranch === undefined) {
    return {
      kind: StatementKind.If,
      condition: parts.condition,
      thenBranch: withTestBinding(parts.condition, thenStatements),
      elseBranch: undefined,
    };
  }

  const elseStatements = statementsOf(parts.elseBranch);
  if (elseStatements === undefined) return undefined;

  return {
    kind: StatementKind.If,
    condition: parts.condition,
    thenBranch: withTestBinding(parts.condition, thenStatements),
    elseBranch: elseStatements,
  };
}

/** The value of a branch, for the expression form of an if. */
function branchValue(ctx: Context, branch: Branch): Result<Expr, InterpretTuffError> {
  if (branch.kind === BranchKind.Value) return ok(branch.expr);
  if (branch.kind === BranchKind.Statement && branch.stmt.kind === StatementKind.Expression) {
    return err(
      malformed(
        ctx.source,
        `found a statement ending in ";" at ${locate(ctx.source, branch.index)}, where a value is required by the if-expression`,
        "a bare branch ending in ; is a statement, and the other branch of this if has a value.",
        `end both branches with ";", such as if (c) f(); else g(); or end neither, such as if (c) 2 else 3`,
      ),
    );
  }
  if (branch.kind === BranchKind.Statement) {
    return err(
      malformed(
        ctx.source,
        `found a statement at ${locate(ctx.source, branch.index)}, where a value is required by the if-expression`,
        "an if-expression takes its value from each branch, and a statement yields none.",
        `use braces with a final expression in each branch, such as if (c) { 2 } else { 3 }`,
      ),
    );
  }
  if (branch.body.result === undefined) {
    return err(
      malformed(
        ctx.source,
        `block at ${locate(ctx.source, branch.index)} has no final expression, where a value is required`,
        "a block yields a value only through its final expression, and this block has none.",
        `add a final expression to the block, such as { 2 }`,
      ),
    );
  }

  return ok(blockNode(branch.body.statements, branch.body.result));
}

/**
 * The expression form of an if. Its value is the branch the condition selects. leading is set for an if that starts a
 * statement, which was perhaps meant as one, so its errors say how to make it one.
 */
export function ifExpression(ctx: Context, parts: IfParts, leading = false): Step<Expr> {
  const last = parts.elseBranch ?? parts.thenBranch;
  if (leading && last.kind === BranchKind.Value && ctx.tokens[parts.next]?.kind === TokenKind.CompoundAssign) {
    return err(compoundTargetError(ctx, parts.next, last.expr));
  }
  if (parts.elseBranch === undefined) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, ctx.tokens[parts.next])}, where "else" is required after the then branch of "if"`,
        "an if without else has no value when its condition is false, so the parser requires else.",
        leading
          ? `end the branch with ";" to make it a statement, such as if (c) f(); or add "else" to give the if a value`
          : `add "else" and a value after the then branch, such as if (true) 2 else 3`,
      ),
    );
  }

  const { elseBranch } = parts;
  return branchValue(ctx, parts.thenBranch).andThen((thenValue) => branchValue(ctx, elseBranch).andThen((elseValue) => parsed(
    {
      kind: ExprKind.If,
      condition: parts.condition,
      thenBranch: withTestValue(parts.condition, thenValue),
      elseBranch: elseValue,
    },
    parts.next,
  )));
}

