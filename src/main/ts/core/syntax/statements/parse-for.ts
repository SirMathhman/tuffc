import { locate } from "../../diagnostics/locate.ts";
import { err } from "../../diagnostics/result.ts";
import { TokenKind } from "../base/tokenize.ts";
import { StatementKind, type ForStatement, type Statement } from "../base/ast.ts";
import { RESERVED, describe, malformed, parseExpression, parsed, type Context, type Step } from "../forms/parse-expr.ts";
import type { BlockParser } from "./parse-if.ts";

/**
 * Parses "for (name in iterable) { statements }" that starts at pos, which is the word for. The body is a
 * braced block with no final value, and no ";" follows its closing brace.
 */
export function parseFor(ctx: Context, pos: number, parseBlockBody: BlockParser): Step<Statement> {
  const open = ctx.tokens[pos + 1];
  if (open?.kind !== TokenKind.OpenParen) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, open)}, where "(" is required after "for"`,
        "the header of a for loop is in parentheses, and the token after for is not an opening parenthesis.",
        "write the loop as for (element in array) { ... }.",
      ),
    );
  }

  const name = ctx.tokens[pos + 2];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, name)}, where a name is required in a for loop`,
        "the loop names each element, and the token here is not a plain name.",
        "write the loop as for (element in array) { ... }, with a plain name for element.",
      ),
    );
  }

  const keyword = ctx.tokens[pos + 3];
  if (keyword?.kind !== TokenKind.Identifier || keyword.text !== "in") {
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, keyword)}, where "in" is required after the name of a for loop`,
        "the header of a for loop is a name, then in, then the array, and the token after the name is not in.",
        "write the loop as for (element in array) { ... }.",
      ),
    );
  }

  const iterable = parseExpression(ctx, pos + 4);
  return iterable.andThen((iterableValue) => {
    const close = ctx.tokens[iterableValue.next];
    if (close?.kind !== TokenKind.CloseParen) {
      return err(
        malformed(
          ctx.source,
          `${describe(ctx.source, close)}, where ")" is required after the array of a for loop`,
          "the header of a for loop ends with its array in parentheses, and the token after the array is not a closing parenthesis.",
          "write the loop as for (element in array) { ... }, with one array name or literal after in.",
        ),
      );
    }

    const opener = ctx.tokens[iterableValue.next + 1];
    if (opener?.kind !== TokenKind.OpenBrace) {
      return err(
        malformed(
          ctx.source,
          `${describe(ctx.source, opener)}, where "{" is required after the header of a for loop`,
          "the body of a for loop is a braced block, and the token after the header is not an opening brace.",
          "write the loop as for (element in array) { ... }.",
        ),
      );
    }

    if (ctx.tokens[iterableValue.next + 2]?.kind === TokenKind.CloseBrace) {
      const empty: ForStatement = { kind: StatementKind.For, name: name.text, iterable: iterableValue.node, body: [] };
      return parsed(empty, iterableValue.next + 3);
    }

    const body = parseBlockBody(ctx, opener, iterableValue.next + 2, []);
    return body.andThen((bodyValue) => {
      if (bodyValue.node.result !== undefined) {
        return err(
          malformed(
            ctx.source,
            `the body of "for" at ${locate(ctx.source, opener.index)} ends in a value, but a for loop has no value`,
            "a for loop is a statement and has no value, so a final value in its body has nowhere to go.",
            `end the last value with ";", such as 1; in for (element in array) { 1; }`,
          ),
        );
      }

      const node: ForStatement = { kind: StatementKind.For, name: name.text, iterable: iterableValue.node, body: bodyValue.node.statements };
      return parsed(node, bodyValue.next + 1);
    });
  });
}
