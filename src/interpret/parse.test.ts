import { expect, test } from "bun:test";
import { parse } from "./parse.ts";
import { tokenize } from "./tokenize.ts";

test("parse binds * tighter than +", () => {
  expect(parse("1 + 2 * 3", tokenize("1 + 2 * 3"))).toMatchObject({
    kind: "binary",
    op: "+",
    left: { kind: "literal", value: 1n },
    right: { kind: "binary", op: "*" },
  });
});

test("parse rejects an operator with no right operand", () => {
  expect(() => parse("1 +", tokenize("1 +"))).toThrow(
    "where a number is required",
  );
});
