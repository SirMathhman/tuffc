import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["1 < 2 == 2 < 3", 1],
  ["true == 1 < 2", 1],
  ["3 > 2 != 1 > 2", 1],
  ["1 < 2 == true", 1],
  ["!true == false", 1],
  ["let mut b = true; b = 1 < 2; b", 1],
  ["!".repeat(1019) + "true", 0],
  ["let mut x = 0; let y = false && { x = 1; true }; x", 0],
  ["let mut x = 0; let y = true || { x = 1; true }; x", 0],
  ["let mut x = 0; let y = true && { x = 1; true }; x", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each(["let mut b = true; b = 1; b", "1 && true"])(
  "interpretTuff(%p) is a type mismatch",
  (input) => {
    expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
      ok: false,
      error: { reason: InterpretTuffReason.TypeMismatch },
    });
  },
);
