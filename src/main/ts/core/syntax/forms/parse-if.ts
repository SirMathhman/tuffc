// The if expression: a condition, a then branch and an else branch.
import { malformed, describe, parsed, type Context, type Step } from "../base/parse-base.ts";
import { TokenKind } from "../base/tokenize.ts";
import { ExprKind, type Expr } from "../base/ast.ts";
import { withTestValue } from "./match/parse-pattern.ts";
import { err } from "../../diagnostics/result.ts";

/** The operand parsers that an if uses, which live in parse-expr.ts. Passed in so the two modules do not import each other. */
export interface IfOperands {
  readonly operand: (ctx: Context, pos: number, suffixes?: boolean) => Step<Expr>;
  readonly valueOperand: (ctx: Context, pos: number) => Step<Expr>;
  readonly expression: (ctx: Context, pos: number) => Step<Expr>;
}

export function parseIf(ctx: Context, pos: number, parsers: IfOperands): Step<Expr> {
  const condition = parsers.operand(ctx, pos + 1, false);
  if (!condition.ok) return condition;

  // After a condition in parentheses, the then branch is a whole expression, since else ends it.
  const wrapped = ctx.tokens[pos + 1]?.kind === TokenKind.OpenParen;
  const thenBranch = (wrapped ? parsers.expression : parsers.valueOperand)(ctx, condition.value.next);
  if (!thenBranch.ok) {
    if (wrapped) return thenBranch;

    return err(
      malformed(
        ctx.source,
        `${thenBranch.error.cause}${thenBranch.error.snippet}`,
        "the condition runs straight into the then branch, so the parser cannot tell where the condition ends.",
        `wrap the condition in parentheses, such as if (1 < 2) 2 else 3`,
      ),
    );
  }

  const elseToken = ctx.tokens[thenBranch.value.next];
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

  const elseBranch = parsers.valueOperand(ctx, thenBranch.value.next + 1);
  if (!elseBranch.ok) return elseBranch;

  return parsed(
    {
      kind: ExprKind.If,
      condition: condition.value.node,
      thenBranch: withTestValue(condition.value.node, thenBranch.value.node),
      elseBranch: elseBranch.value.node,
    },
    elseBranch.value.next,
  );
}
