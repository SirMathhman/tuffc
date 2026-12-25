import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["let x = 100U8; x is U8", 1],
  ["let x = 100U8; x is I32", 0],
  ["1 is I32", 1],
  ["300 is U8", 0],
  ["true is U8", 0],
  ["1 + 1 is I32", 1],
  ["100U8 is U8 == true", 1],
  ["[1, 2] is [I32; 2]", 1],
  ["[1, 2, 3] is [I32; 2]", 0],
  ["[[1], [2]] is [[I32; 1]; 2]", 1],
  ["[[1], [2]] is [I32; 2]", 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<string>(["1 is Number", "1 is U7", "1 is [U8; 2U8]", "1 is", "let is = 1; is"])(
  "interpretTuff(%p) is a malformed expression",
  (input) => {
    expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
      ok: false,
      error: { reason: InterpretTuffReason.MalformedExpression },
    });
  },
);

test("an array type of length 0 is malformed, with a fix that gives a length of at least 1 (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("1 is [I32; 0]"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  expect(result.ok ? "" : result.error.fix).toContain("[I32; 1]");
});

test("an array type without a length says to write the length (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("1 is [I32]"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  expect(result.ok ? "" : result.error.fix).toContain("[I32; 2]");
});

test("an array type whose length is not a plain number says so (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("1 is [I32; x]"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  expect(result.ok ? "" : result.error.fix).toContain("plain number");
});
