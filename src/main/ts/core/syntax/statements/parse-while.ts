import { locate } from "../../diagnostics/locate.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TokenKind } from "../base/tokenize.ts";
import { StatementKind, type Statement, type WhileStatement } from "../base/ast.ts";
import {
  describe,
  malformed,
  parseOperand,
  parsed,
  type Context,
  type Step,
} from "../forms/parse-expr.ts";
import type { BlockParser } from "./parse-if.ts";

/**
 * Parses "while operand { statements }" that starts at pos. The body is a braced
 * block with no final value, and no ";" follows its closing brace.
 */
export function parseWhile(
  ctx: Context,
  pos: number,
  parseBlockBody: BlockParser,
): Step<Statement> {
  const condition = parseOperand(ctx, pos + 1);
  return condition.andThen((conditionValue) => {
    const opener = ctx.tokens[conditionValue.next];
    if (opener?.kind !== TokenKind.OpenBrace) {
      return err(
        malformed(
          ctx.source,
          `${describe(ctx.source, opener)}, where "{" is required after the condition of "while"`,
          "the body of while is a braced block, and the token after the condition is not an opening brace.",
          `wrap the condition in parentheses, such as while (x < 4) { x += 1; }`,
        ),
      );
    }

    if (ctx.tokens[conditionValue.next + 1]?.kind === TokenKind.CloseBrace) {
      const empty: WhileStatement = {
        kind: StatementKind.While,
        condition: conditionValue.node,
        body: [],
      };
      return parsed(empty, conditionValue.next + 2);
    }

    const body = parseBlockBody(ctx, opener, conditionValue.next + 1, []);
    return body.andThen((bodyValue) => {
      if (bodyValue.node.result !== undefined) {
        return err(
          malformed(
            ctx.source,
            `the body of "while" at ${locate(ctx.source, opener.index)} ends in a value, but a while loop has no value`,
            "a while loop is a statement and has no value, so a final value in its body has nowhere to go.",
            `end the last value with ";", such as 1; in while (x < 4) { 1; }`,
          ),
        );
      }

      const node: WhileStatement = {
        kind: StatementKind.While,
        condition: conditionValue.node,
        body: bodyValue.node.statements,
      };
      return parsed(node, bodyValue.next + 1);
    });
  });
}
