import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test('"let array = [1, 2, 3]; array[0] + array[1] + array[2]" => 6', () => {
  expect(outcomeOf(interpretAndCompileTuff("let array = [1, 2, 3]; array[0] + array[1] + array[2]"))).toEqual({ ok: true, value: 6 });
});

test.each<[string, number]>([
  ["[1, 2][1]", 2],
  ["[true, false][1]", 0],
  ["let a = [[1, 2], [3, 4]]; a[1][0]", 3],
  ["let a = [1, 2]; let i : USize = 1USize; if (i < a.length) a[i] else 0I32", 2],
  ["let a = [5, 6]; a[1] * (1 + 0) * 2", 12],
  ["let a = [1]; if (a[0] == 1) a[0] else 9", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["let a = [1, 2]; a[2]", InterpretTuffReason.IndexOutOfRange],
  ["let a = [1, 2]; let i = 0; a[i + 5]", InterpretTuffReason.IndexOutOfRange],
  ["let a = [1, true]; 0", InterpretTuffReason.TypeMismatch],
  ["let a = [[1], [true]]; 0", InterpretTuffReason.TypeMismatch],
  ["let a = [1]; a[true]", InterpretTuffReason.TypeMismatch],
  ["let a = 1; a[0]", InterpretTuffReason.TypeMismatch],
  ["let a = [1]; a + 1", InterpretTuffReason.TypeMismatch],
  ["let a = [1]; a", InterpretTuffReason.TypeMismatch],
  ["[1][0][0]", InterpretTuffReason.TypeMismatch],
  ["let a = [1]; a[0] == true", InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

test("an empty array literal is a malformed expression", () => {
  expect(outcomeOf(interpretAndCompileTuff("let a = []; 0"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});
