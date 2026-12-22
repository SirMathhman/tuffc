import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let x = 5USize; x", 5],
  ["0 - 3ISize", -3],
  ["let x : USize = 7; x", 7],
  ["1 + 2USize", 3],
  ["let x = 3USize; x is USize", 1],
  ["let x = 3USize; x is ISize", 0],
  ["type Idx = USize; let i : Idx = 4USize; i", 4],
  ["let a = [1USize, 2USize]; a[1]", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["0USize - 1USize", InterpretTuffReason.Overflow],
  ["let x : ISize = 9223372036854775808; x", InterpretTuffReason.Overflow],
  ["18446744073709551616USize", InterpretTuffReason.Overflow],
  ["1USize + 1U8", InterpretTuffReason.TypeMismatch],
  ["let x : USize = 1; let y : ISize = x; y", InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) fails", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
