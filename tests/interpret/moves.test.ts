import { expect, test } from "bun:test";
import { interpretTuff } from "../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { ok } from "../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let a = [1]; let b = a; 0", 0],
  ["let mut a = [1]; let b = a; a = [2]; a[0]", 2],
  ["let mut a = [[1], [2]]; let x = a[0]; a[0] = [5]; a[0][0]", 5],
  ["let a = [1]; let b = a; let a = [2]; a[0]", 2],
  ["let a = [1]; let b = a; let c = b; 3", 3],
  ["let mut a = [1]; let mut i = 0; while (i < 2) { let b = a; a = [3]; i += 1; } a[0]", 3],
  ["let x = 1; let y = x; x", 1],
  ["let a = [1]; { let r = &a; r[0] }", 1],
  ["let a = [1]; { let b = a; } 0", 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["let a = [1]; let b = a; a[0]", InterpretTuffReason.UseAfterMove],
  ["let a = [1]; let b = a; let c = a; 0", InterpretTuffReason.UseAfterMove],
  ["let a = [1]; let b = [a]; a[0]", InterpretTuffReason.UseAfterMove],
  ["let a = [1]; let c = if (true) a else [2]; a[0]", InterpretTuffReason.UseAfterMove],
  ["let mut a = [[1], [2]]; let x = a[0]; a[1][0]", InterpretTuffReason.UseAfterMove],
  ["let a = [1]; let r = &a; let b = a; r[0]", InterpretTuffReason.MoveRejected],
  ["let a = [1]; let r = &a[0]; let b = a; 0", InterpretTuffReason.MoveRejected],
  ["let mut a = [1]; let r = &a; let b = &a; a = [2]; let c = a; r[0]", InterpretTuffReason.MoveRejected],
  ["let a = [1]; let r = &a; let b = a; let c = r; 0", InterpretTuffReason.MoveRejected],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
