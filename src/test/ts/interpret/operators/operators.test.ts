import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["true && true", 1],
  ["true && false", 0],
  ["false || true", 1],
  ["false || false", 0],
  ["!true", 0],
  ["!!true", 1],
  ["1 == 1", 1],
  ["1 != 1", 0],
  ["true == false", 0],
  ["true != false", 1],
  ["1 < 2", 1],
  ["1 > 2", 0],
  ["2 <= 2", 1],
  ["1 >= 2", 0],
  ["1 + 2 * 3 == 7", 1],
  ["true || false && false", 1],
  ["!false && false", 0],
  ["1 < 2 && 2 < 3", 1],
  ["1 < 2 == true", 1],
  ["!(1 == 2)", 1],
  ["{ 2 } < 3 && true", 1],
  ["let x = 1 < 2; let y = &x; !*y || false", 0],
  ["let mut x = 0; x = 1; x == 1", 1],
  ["let x = 1; x == 1; x", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, string]>([
  ["1 && true", "two booleans"],
  ["false || 0", "two booleans"],
  ["!1", "a boolean is required"],
  ["1 == true", "same type"],
  ["true < false", "two numbers"],
  ["(1 < 2) + 1", "arithmetic operator"],
])("interpretTuff(%p) is a type mismatch mentioning %p", (input, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
    ok: false,
    error: {
      reason: InterpretTuffReason.TypeMismatch,
      cause: expect.stringContaining(cause),
    },
  });
});

test.each(["true &&", "!", "1 < ", "|| true"])(
  "interpretTuff(%p) is a malformed expression",
  (input) => {
    expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
      ok: false,
      error: { reason: InterpretTuffReason.MalformedExpression },
    });
  },
);

test("a single | in an expression is malformed, since | only joins the members of a union type", () => {
  expect(outcomeOf(interpretAndCompileTuff("true | false"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});
