import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const ADD = "fn add(first : I32, second : I32) : I32 => first + second;";

test.each<[string, number]>([
  [`${ADD} let func : &(I32, I32) => I32 = add; func(3, 4)`, 7],
  [`${ADD} let func = add; func(3, 4)`, 7],
  [`${ADD} let func : (I32, I32) => I32 = add; func(3, 4)`, 7],
  [`${ADD} let func : &mut (I32, I32) => I32 = add; func(3, 4)`, 7],
  [`${ADD} let func : &(I32, I32) => I32 = add; let other : &(I32, I32) => I32 = func; other(1, 2)`, 3],
  ["let f : &(I32) => I32 = (x : I32) => x + 1; f(4)", 5],
  ["let y : I32 = 10; let f = (x : I32) => x + y; f(5)", 15],
  ["let mut total : I32 = 0; let f = (x : I32) => { total = total + x; total }; f(5); f(6); total", 11],
  ["let mut total : I32 = 0; let f : &mut (I32) => I32 = (x : I32) => { total = total + x; total }; f(5)", 5],
  ["let mut total : I32 = 0; let f : &mut (I32) => I32 = (x : I32) => { total = total + x; total }; f(5); total", 5],
  ["fn twice(x : I32) : I32 => x * 2; let f : &(I32) => I32 = twice; f(4)", 8],
])("interpretTuff(%p) is ok with %p", (input, value) => {
  expect(interpretTuff(input)).toEqual(ok(value));
});

test.each<[string, InterpretTuffReason]>([
  [`${ADD} let func : &(I32) => I32 = add; 1`, InterpretTuffReason.TypeMismatch],
  ["let mut total : I32 = 0; let f : &(I32) => I32 = (x : I32) => { total = total + x; total }; 1", InterpretTuffReason.TypeMismatch],
  [`${ADD} let func : (I32, I32) => I32 = add; func(3, 4) + func(1, 2)`, InterpretTuffReason.UseAfterMove],
  [`${ADD} let func : (I32, I32) => I32 = add; let other = func; func(3, 4)`, InterpretTuffReason.UseAfterMove],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
