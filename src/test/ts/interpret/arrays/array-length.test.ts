import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["let mut array = [0]; array = [5]; array[0]", 5],
  ["let mut a = [[1, 2]]; let mut b = a[0]; b = [7, 8]; b[1]", 8],
  ["let mut a = [0]; let b = [1, 2]; let mut d = [3, 4]; d = b; d[1]", 2],
  ["let mut a = [[1, 2], [3, 4]]; a[0] = [5, 6]; a[0][1]", 6],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<string>([
  "let mut array = [0]; array = [1, 2]; array[0]",
  // The branches have different lengths, so the length of a is not known before the run.
  "let mut a = [0]; a = if (true) { [1] } else { [1, 2] }; a[0]",
  "let mut a = [1]; a = if (true) { [1, 2] } else { [3, 4] }; a[0]",
  "let mut a = [0]; let mut b = [[1, 2]]; let r = &b; a = r[0]; a[0]",
  "let mut a = [[1, 2], [3, 4]]; a[0] = [5]; a[0][0]",
  "let mut a = [[1, 2], [3, 4]]; a = [[1], [2]]; a[0][0]",
  "let mut a = [[1, 2], [3, 4]]; let r = &mut a; r[1] = [4, 5, 6]; a[1][2]",
])("interpretTuff(%p) is a type mismatch", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});
