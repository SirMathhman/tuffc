// The if expression: a condition, a then branch and an else branch.
import { malformed, describe, parsed, type Context, type Step } from "../base/parse-base.ts";
import { TokenKind } from "../base/tokenize.ts";
import { ExprKind, type Expr } from "../base/ast.ts";
import { withTestValue } from "./match/parse-pattern.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";

/** The operand parsers that an if uses, which live in parse-expr.ts. Passed in so the two modules do not import each other. */
export interface IfOperands {
  readonly operand: (ctx: Context, pos: number, suffixes?: boolean) => Step<Expr>;
  readonly valueOperand: (ctx: Context, pos: number) => Step<Expr>;
  readonly expression: (ctx: Context, pos: number) => Step<Expr>;
}

/** The condition of an if and its then branch, which both forms of if read first. */
export interface IfHead<T> {
  readonly condition: Expr;
  readonly thenBranch: T;
}

/** Parses "if operand branch" that starts at pos. parseThen reads the branch, which is a whole expression when wrapped is set. */
export function parseIfHead<T>(
  ctx: Context,
  pos: number,
  operand: (ctx: Context, pos: number, suffixes?: boolean) => Step<Expr>,
  parseThen: (at: number, wrapped: boolean) => Result<T, InterpretTuffError>,
): Result<IfHead<T>, InterpretTuffError> {
  const condition = operand(ctx, pos + 1, false);
  return condition.andThen((conditionValue) => {
    // After a condition in parentheses, the then branch is a whole expression, since else ends it.
    const wrapped = ctx.tokens[pos + 1]?.kind === TokenKind.OpenParen;
    const thenBranch = parseThen(conditionValue.next, wrapped);
    return thenBranch.match<Result<IfHead<T>, InterpretTuffError>>(
      (branch) => ok({ condition: conditionValue.node, thenBranch: branch }),
      (error) => {
        if (wrapped) return err(error);

        return err(
          malformed(
            ctx.source,
            `${error.cause}${error.snippet}`,
            "the condition runs straight into the then branch, so the parser cannot tell where the condition ends.",
            `wrap the condition in parentheses, such as if (1 < 2) 2 else 3`,
          ),
        );
      },
    );
  });
}

export function parseIf(ctx: Context, pos: number, parsers: IfOperands): Step<Expr> {
  return parseIfHead(ctx, pos, parsers.operand, (at, wrapped) => (wrapped ? parsers.expression : parsers.valueOperand)(ctx, at)).andThen(({ condition, thenBranch }) => {
    const elseToken = ctx.tokens[thenBranch.next];
    if (elseToken?.kind !== TokenKind.Identifier || elseToken.text !== "else") {
      return err(
        malformed(
          ctx.source,
          `${describe(ctx.source, elseToken)}, where "else" is required after the then branch of "if"`,
          "an if without else has no value when its condition is false, so the parser requires else.",
          `add "else" and a value after the then branch, such as if (true) 2 else 3`,
        ),
      );
    }

    const elseBranch = parsers.valueOperand(ctx, thenBranch.next + 1);
    return elseBranch.andThen((elseBranchValue) => parsed(
      {
        kind: ExprKind.If,
        condition,
        thenBranch: withTestValue(condition, thenBranch.node),
        elseBranch: elseBranchValue.node,
      },
      elseBranchValue.next,
    ));
  });
}
