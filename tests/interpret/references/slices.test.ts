import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const ARRAY = "let mut a = [1I32, 2I32, 3I32];";

test.each<[string, number]>([
  ["fn f(s : &[I32]) : USize => s.length; let a = [1I32, 2I32]; let b = [1I32, 2I32, 3I32]; f(&a) + f(&b)", 5],
  ["fn f(s : &mut [I32]) => { s[0] = 5I32; } let mut a = [1I32, 2I32]; f(&mut a); a[0]", 5],
  [`${ARRAY} let s = &a[1..3]; s[0] + s[1]`, 5],
  [`${ARRAY} { let s = &mut a[1..]; s[0] = 20I32; } a[1]`, 20],
  [`${ARRAY} let s = &a[..2]; s.length`, 2],
  [`${ARRAY} let s = &a[..]; s.length`, 3],
  [`${ARRAY} let s = &a[1..1]; s.length`, 0],
  [`${ARRAY} let s = &(a[1..]); let t = &s[1..]; t[0]`, 3],
  ["let mut g = [[1I32, 2I32], [3I32, 4I32]]; { let s = &mut g[1][..]; s[0] = 9I32; } g[1][0]", 9],
  ["fn tail(s : &[I32]) : &[I32] => &s[1..]; let a = [1I32, 2I32]; let t = tail(&a); t[0]", 2],
  ["fn first<copy T>(s : &[T]) : T => s[0]; let a = [4I32]; first(&a) + first<I32>(&a[0..])", 8],
  ["struct W { s : &[I32] } let a = [1I32, 2I32]; let w = W { s : &a[1..] }; w.s[0]", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  [`${ARRAY} let s = &a[1..4]; 0`, InterpretTuffReason.IndexOutOfRange, "the range 1..4 is outside the array"],
  [`${ARRAY} let s = &a[2..1]; 0`, InterpretTuffReason.IndexOutOfRange, "the range 2..1 is outside the array"],
  [`${ARRAY} let s = &a[1..]; s[2]`, InterpretTuffReason.IndexOutOfRange, "which has 2 elements"],
  ["let a = [1I32]; let s = &mut a[..]; 0", InterpretTuffReason.ImmutableAssignment, "cannot be borrowed with &mut"],
  [`${ARRAY} let s = &a[..]; a[0] = 9I32; s[0]`, InterpretTuffReason.ReferenceMisuse, "while s borrows it"],
  ["fn f() : &[I32] => { let a = [1I32]; &a[..] } f()[0]", InterpretTuffReason.ReferenceMisuse, "goes out of scope first"],
  ["fn f(s : &[I32; 2]) : I32 => s[0]; let a = [1I32, 2I32]; let s = &a[..]; f(s)", InterpretTuffReason.TypeMismatch, "slice of i32"],
  [`${ARRAY} let s = a[0..2]; 0`, InterpretTuffReason.MalformedExpression, "a range is not an index"],
  [`${ARRAY} let s = a[..2]; 0`, InterpretTuffReason.MalformedExpression, "a range is not an index"],
  ["let x = 1; let s = &x[..]; 0", InterpretTuffReason.TypeMismatch, "needs an array"],
])("interpretTuff(%p) is a %s", (input, reason, cause) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});
