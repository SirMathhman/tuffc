import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each([
  "let mut x = 1; if (false) { x += true; } x",
  "if (false) { 1 + true } else 2",
  "if (false) { true && 1 } else 2",
  "if (false) { 1 == true } else 2",
  "if (true) { 1 + 2 } else { true && false }",
])("an operand of the wrong kind in %p is a type mismatch, even in an untaken branch", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});

test("a compound assignment with the right operand kind is accepted", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; x += 2; x"))).toEqual({ ok: true, value: 3 });
});
