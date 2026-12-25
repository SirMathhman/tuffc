import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["let a = [1, 2]; let r = &a; r[1]", 2],
  ["let mut a = [1, 2]; let r = &mut a; r[0] = 9; a[0]", 9],
  ["let mut a = [1, 2]; let r = &mut a[1]; *r = 8; a[1]", 8],
  ["let mut a = [[1, 2], [3, 4]]; let r = &mut a[0]; r[1] = 5; a[0][1]", 5],
  ["let mut a = [1, 2]; let r = &mut a; r[1] = 7; a[1]", 7],
  ["let mut a = [1]; let m = &mut a; let s = &m; s[0] = 4; a[0]", 4],
  ["let a = [3, 4]; let r = &a[1]; *r", 4],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["let a = [1]; let r = &mut a; 0", InterpretTuffReason.ImmutableAssignment],
  ["let a = [1]; let r = &a; r[0] = 2; 0", InterpretTuffReason.ImmutableAssignment],
  ["let mut a = [1, 2]; let r = &a[0]; r", InterpretTuffReason.TypeMismatch],
  ["let a = [1]; let r = &a[5]; 0", InterpretTuffReason.IndexOutOfRange],
  ["let a = [1]; let r = &a[true]; 0", InterpretTuffReason.TypeMismatch],
  ["let zz = [1]; let r = &nope[0]; 0", InterpretTuffReason.UnknownIdentifier],
  ["let mut x = 1; let r = &mut x; r[0] = 2; 0", InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

test.each<[string, number]>([
  ["let a = [1]; let r = &a; let v = *r; 0", 0],
  ["let mut a = [1]; let r = &mut a; *r = [2]; 0", 0],
])("%p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: true, value: expected });
});
