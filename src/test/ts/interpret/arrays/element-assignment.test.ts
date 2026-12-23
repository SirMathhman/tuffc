import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";

test.each<[string, number]>([
  ["let mut a = [1, 2]; a[0] = 5; a[0]", 5],
  ["let mut a = [1, 2]; let i = 1; a[i] = 7; a[1]", 7],
  ["let mut a = [[1, 2], [3]]; a[0][1] = 9; a[0][1]", 9],
  ["let mut a = [true]; a[0] = false; a[0]", 0],
  ["let mut a = [1]; if (false) a[0] = 2; else a[0] = 3; a[0]", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretAndCompileTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["let a = [1]; a[0] = 2; a[0]", InterpretTuffReason.ImmutableAssignment],
  ["let mut a = [1]; a[0] = true; a[0]", InterpretTuffReason.TypeMismatch],
  ["let mut a = [1]; a = [true]; a[0]", InterpretTuffReason.TypeMismatch],
  ["let mut a = [[1, 2], [3]]; a[1] = [4, 5, 6]; a[1][2]", InterpretTuffReason.TypeMismatch],
  ["let mut a = [1]; a = [4, 5]; a[1]", InterpretTuffReason.TypeMismatch],
  ["let mut a = [1]; a[1] = 2; a[0]", InterpretTuffReason.IndexOutOfRange],
  ["let mut a = 1; a[0] = 2; a", InterpretTuffReason.TypeMismatch],
  ["let mut a = [1]; a[true] = 2; a[0]", InterpretTuffReason.TypeMismatch],
  ["b[0] = 1; 0", InterpretTuffReason.UnknownIdentifier],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(interpretAndCompileTuff(input)).toMatchObject({ ok: false, error: { reason } });
});

test("an element assignment without its semicolon is malformed", () => {
  expect(interpretAndCompileTuff("let mut a = [1]; a[0] = 2")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("a compound assignment to an element is a malformed expression", () => {
  expect(interpretAndCompileTuff("let mut a = [1]; a[0] += 1; a[0]")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});
