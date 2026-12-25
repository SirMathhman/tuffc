import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["let x = if (true) [1] else [2]; x[0]", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<string>(["if (true) [1] else [2]", "if (false) [1] else [2][0]", "let mut a = [0]; a = if (true) [1] else [1, 2]; a[0]"])(
  "interpretTuff(%p) is a type mismatch, not a parse error",
  (input) => {
    expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
      ok: false,
      error: { reason: InterpretTuffReason.TypeMismatch },
    });
  },
);
