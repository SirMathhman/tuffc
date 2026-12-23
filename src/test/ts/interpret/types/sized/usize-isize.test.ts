import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";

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
  expect(interpretAndCompileTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["0USize - 1USize", InterpretTuffReason.Overflow],
  ["let x : ISize = 9223372036854775808; x", InterpretTuffReason.Overflow],
  ["18446744073709551616USize", InterpretTuffReason.Overflow],
  ["1USize + 1U8", InterpretTuffReason.TypeMismatch],
  ["let x : USize = 1; let y : ISize = x; y", InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) fails", (input, reason) => {
  expect(interpretAndCompileTuff(input)).toMatchObject({ ok: false, error: { reason } });
});

test.each<[string, number]>([
  ["let x = 5U64; x", 5],
  ["0 - 3I64", -3],
  ["let x : I64 = 9007199254740991; x", 9007199254740991],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretAndCompileTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["0U64 - 1U64", InterpretTuffReason.Overflow],
  ["18446744073709551616U64", InterpretTuffReason.Overflow],
  ["let x : I64 = 9223372036854775808; x", InterpretTuffReason.Overflow],
  ["18446744073709551615U64", InterpretTuffReason.TooLarge],
  ["let x : I64 = 9007199254740992; x", InterpretTuffReason.TooLarge],
])("interpretTuff(%p) fails", (input, reason) => {
  expect(interpretAndCompileTuff(input)).toMatchObject({ ok: false, error: { reason } });
});

test.each(["USize", "ISize"])("a bare this keeps the type of a %s field", (suffix) => {
  const input = `let x = 5${suffix}; let s = this; if (false) { let y : U8 = s.x; } 1`;
  expect(interpretAndCompileTuff(input)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
});

test.each<[string, number]>([
  ["let x : USize = 9007199254740993; x > 1USize", 1],
  ["fn f(n : USize) : Bool => n > 1USize; f(18446744073709551615)", 1],
])("a large plain literal takes its annotated type: %p", (input, expected) => {
  expect(interpretAndCompileTuff(input)).toEqual(ok(expected));
});

test.each(["9007199254740993USize", "18446744073709551615USize", "0ISize - 9223372036854775807ISize"])("%p is not rounded", (input) => {
  expect(interpretAndCompileTuff(input)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooLarge } });
});
