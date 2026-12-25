import { expect, test } from "bun:test";
import { parse } from "../../../main/ts/core/syntax/parse.ts";
import { tokenize, type Token } from "../../../main/ts/core/syntax/base/tokenize.ts";
import { outcomeOf } from "../outcome.ts";

/** Tokenizes input that is expected to be valid, so the tests can focus on parsing. */
function tokensOf(source: string): Token[] {
  const result = outcomeOf(tokenize(source));
  if (!result.ok) throw result.error;

  return result.value;
}

test("parse binds * tighter than +", () => {
  expect(outcomeOf(parse("1 + 2 * 3", tokensOf("1 + 2 * 3")))).toMatchObject({
    ok: true,
    value: {
      kind: "binary",
      op: "+",
      left: { kind: "literal", value: 1n },
      right: { kind: "binary", op: "*" },
    },
  });
});

test("parse returns malformed-expression for an operator with no right operand", () => {
  expect(outcomeOf(parse("1 +", tokensOf("1 +")))).toMatchObject({
    ok: false,
    error: { reason: "malformed-expression" },
  });
});

test("parse makes a parenthesized sum the left operand of *", () => {
  expect(outcomeOf(parse("(1 + 2) * 3", tokensOf("(1 + 2) * 3")))).toMatchObject({
    ok: true,
    value: {
      kind: "binary",
      op: "*",
      left: { kind: "binary", op: "+" },
      right: { kind: "literal", value: 3n },
    },
  });
});

test("parse makes a braced sum the left operand of * the same way", () => {
  expect(outcomeOf(parse("{ 2 + 3 } * 4", tokensOf("{ 2 + 3 } * 4")))).toMatchObject({
    ok: true,
    value: {
      kind: "binary",
      op: "*",
      left: { kind: "binary", op: "+" },
      right: { kind: "literal", value: 4n },
    },
  });
});

test("parse makes a block with statements the left operand of *", () => {
  expect(
    outcomeOf(parse("{ let x = 1; x } * 2", tokensOf("{ let x = 1; x } * 2"))),
  ).toMatchObject({
    ok: true,
    value: {
      kind: "binary",
      op: "*",
      left: { kind: "block", statements: [{ kind: "let", name: "x" }] },
      right: { kind: "literal", value: 2n },
    },
  });
});

test.each(["(1", "1)", "()", "{1)", "(1}", "{}"])(
  "parse returns malformed-expression for unbalanced or empty groups in %p",
  (input) => {
    expect(outcomeOf(parse(input, tokensOf(input)))).toMatchObject({
      ok: false,
      error: { reason: "malformed-expression" },
    });
  },
);
