import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["true is Bool", 1],
  ["false is Bool", 1],
  ["1 is Bool", 0],
  ["100U8 is Bool", 0],
  ["true == true is Bool", 1],
  ["[true, false] is [Bool; 2]", 1],
  ["[true, false, true] is [Bool; 2]", 0],
  ["[true, false] is [U8; 2]", 0],
  ["let x: Bool = true; let r = &x; *r is Bool", 1],
  ["[[true], [false]] is [[Bool; 1]; 2]", 1],
  ["let x: Bool = true; x is Bool", 1],
  ["let x: Bool = true; x", 1],
  ["let x: Bool = false; x", 0],
  ["let x: [Bool; 2] = [true, false]; x is [Bool; 2]", 1],
  ["let x: [Bool; 2] = [true, false]; x[1]", 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<string>(["let Bool = 1; Bool", "let U8 = 1; U8"])("interpretTuff(%p) is a malformed expression (reviewer-provided)", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test.each<string>(["let x: Bool = 1; x", "let x: Bool = 1U8; x", "let x: U8 = true; x", "let x: [Bool; 2] = [true, 1]; x", "let x: [Bool; 2] = [1U8, 2U8]; x[0]"])(
  "interpretTuff(%p) is a type mismatch",
  (input) => {
    expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
      ok: false,
      error: { reason: InterpretTuffReason.TypeMismatch },
    });
  },
);
