import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test('"let array = [1, 2, 3]; array[0] + array[1] + array[2]" => 6', () => {
  expect(interpretTuff("let array = [1, 2, 3]; array[0] + array[1] + array[2]")).toEqual(ok(6));
});

test.each<[string, number]>([
  ["[1, 2][1]", 2],
  ["[true, false][1]", 0],
  ["let a = [[1, 2], [3]]; a[1][0]", 3],
  ["let a = [1, 2]; let i = 0; a[i + 1]", 2],
  ["let a = [5, 6]; a[1 + 0] * 2", 12],
  ["let a = [1]; if (a[0] == 1) a[0] else 9", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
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
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});

test("an empty array literal is a malformed expression", () => {
  expect(interpretTuff("let a = []; 0")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});
