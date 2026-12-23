import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";

test.each<[string, number]>([
  ["let x = if (true) [1] else [2]; x[0]", 1],
  ["let mut a = [0]; a = if (true) [1] else [1, 2]; a[0]", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretAndCompileTuff(input)).toEqual(ok(expected));
});

test.each<string>(["if (true) [1] else [2]", "if (false) [1] else [2][0]"])(
  "interpretTuff(%p) is a type mismatch, not a parse error",
  (input) => {
    expect(interpretAndCompileTuff(input)).toMatchObject({
      ok: false,
      error: { reason: InterpretTuffReason.TypeMismatch },
    });
  },
);
