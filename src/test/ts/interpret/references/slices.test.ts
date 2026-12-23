import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";

const ARRAY = "let mut a = [1I32, 2I32, 3I32];";
const G = `fn g(x : &[I32; 3]) : I32 => x[2];`;

test.each<[string, number]>([
  ["fn f(s : &[I32]) : USize => s.length; let a = [1I32, 2I32]; let b = [1I32, 2I32, 3I32]; if (plusUSize(f(&a), f(&b)) == 5USize) 1 else 0", 1],
  ["fn f(s : &mut [I32]) => { if (s.length > 0USize) { s[0] = 5I32; } } let mut a = [1I32, 2I32]; f(&mut a); a[0]", 5],
  [`${ARRAY} let s = &a[1..3]; plusI32(s[0], s[1])`, 5],
  [`${ARRAY} { let s = &mut a[1..]; s[0] = 20I32; } a[1]`, 20],
  [`${ARRAY} let s = &a[..2]; if (s.length == 2USize) 1 else 0`, 1],
  [`${ARRAY} let s = &a[..]; if (s.length == 3USize) 1 else 0`, 1],
  [`${ARRAY} let s = &a[1..1]; if (s.length == 0USize) 1 else 0`, 1],
  [`${ARRAY} let s = &(a[1..]); let t = &s[1..]; t[0]`, 3],
  ["let mut g = [[1I32, 2I32], [3I32, 4I32]]; { let s = &mut g[1][..]; s[0] = 9I32; } g[1][0]", 9],
  ["fn tail(s : &[I32]) : &[I32] => if (s.length >= 1USize) &s[1..] else s; let a = [1I32, 2I32]; let t = tail(&a); if (t.length > 0USize) t[0] else 0I32", 2],
  ["fn first<copy T>(s : &[T], d : T) : T => if (s.length > 0USize) s[0] else d; let a = [4I32]; plusI32(first(&a, 0I32), first<I32>(&a[0..], 0I32))", 8],
  ["struct W { s : &[I32] } let a = [1I32, 2I32]; let w = W { s : &a[1..] }; let s = w.s; if (s.length > 0USize) s[0] else 0I32", 2],
  // (reviewer-provided)
  [`let a = [1I32]; let b = [1I32]; let mut s : &[I32] = &a; s = &b; if (s.length == 1USize) 1 else 0`, 1],
  [`fn f(s : &mut &[I32], t : &[I32]) : Void => { *s = t; }; let a = [1I32, 2I32, 3I32]; let mut r : &[I32] = &a; f(&mut r, &a[..1]); if (r.length == 1USize) 1 else 0`, 1],
  [`let a = [1I32, 2I32]; let b = [1I32]; let mut s : &[I32] = &a; s = &b; if (s.length == 1USize) 1 else 0`, 1],
  [`let a = [1I32, 2I32]; let s = &a[1..]; let mut r : &[I32] = &a; r = s; if (r.length == 1USize) 1 else 0`, 1],
  [`let a = [1I32, 2I32, 3I32]; let mut t = 0I32; for (x in &a[1..]) { t = plusI32(t, x); } t`, 5],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretAndCompileTuff(guarded(input))).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  [`${ARRAY} let s = &a[1..4]; 0`, InterpretTuffReason.IndexOutOfRange, "the end of a range is not proven to be at most the length"],
  [`${ARRAY} let s = &a[2..1]; 0`, InterpretTuffReason.IndexOutOfRange, "the start of a range is not proven to be at most its end"],
  [`${ARRAY} let s = &a[1..]; s[2]`, InterpretTuffReason.IndexOutOfRange, "index of an array or slice is not proven"],
  ["let a = [1I32]; let s = &mut a[..]; 0", InterpretTuffReason.ImmutableAssignment, "cannot be borrowed with &mut"],
  [`${ARRAY} let s = &a[..]; a[0] = 9I32; s[0]`, InterpretTuffReason.ReferenceMisuse, "while s borrows it"],
  ["fn f() : &[I32] => { let a = [1I32]; &a[..] } let t = f(); if (t.length > 0USize) t[0] else 0I32", InterpretTuffReason.ReferenceMisuse, "goes out of scope first"],
  ["fn f(s : &[I32; 2]) : I32 => s[0]; let a = [1I32, 2I32]; let s = &a[..]; f(s)", InterpretTuffReason.TypeMismatch, "slice of i32"],
  [`${ARRAY} let s = a[0..2]; 0`, InterpretTuffReason.MalformedExpression, "a range is not an index"],
  [`${ARRAY} let s = a[..2]; 0`, InterpretTuffReason.MalformedExpression, "a range is not an index"],
  ["let x = 1; let s = &x[..]; 0", InterpretTuffReason.TypeMismatch, "needs an array"],
  // (reviewer-provided)
  [`${G} let a = [1I32, 2I32, 3I32]; if (false) { let s = if (false) &a else &a[..1]; g(s); } 1`, InterpretTuffReason.TypeMismatch, "slice"],
  [`${G} let a = [1I32, 2I32, 3I32]; if (false) { let s = { if (true) yield &a; &a[..1] }; g(s); } 1`, InterpretTuffReason.TypeMismatch, "slice"],
  [`fn f(s : &mut &[I32], t : &[I32]) : Void => { *s = t; }; ${G} let a = [1I32, 2I32, 3I32]; let mut r = &a; if (false) { f(&mut r, &a[..1]); g(r); } 1`, InterpretTuffReason.TypeMismatch, "slice"],
  [`let mut a = [1I32, 2I32, 3I32]; let f = () => &a[1]; let s = f(); a[1] = 9I32; *s`, InterpretTuffReason.ReferenceMisuse, "while s borrows it"],
  [`let mut a = [1I32, 2I32, 3I32]; let f = () => &a[1..]; let s = f(); a = [7I32, 8I32, 9I32]; if (s.length > 0USize) s[0] else 0I32`, InterpretTuffReason.ReferenceMisuse, "while s borrows it"],
  [`let mut a = [1I32, 2I32, 3I32]; let s = &mut a[..]; let mut t = 0I32; for (x in s) { s[2] = 9I32; t = plusI32(t, x); } t`, InterpretTuffReason.ReferenceMisuse, "the loop borrows"],
  [`let mut a = [1I32, 2I32, 3I32]; let s = &a[..]; let mut t = 0I32; for (x in s) { a[0] = 9I32; t = plusI32(t, x); } t`, InterpretTuffReason.ReferenceMisuse, "the loop borrows"],
  // (reviewer-provided) Borrowing a whole array copies nothing, but a range copies each element it borrows.
  [`let a = [0; 400000]; let mut i = 0; while (i < 10) { let s = &a[..]; i = i + 1; } i`, InterpretTuffReason.LoopLimit, "statements and calls"],
])("interpretTuff(%p) is a %s", (input, reason, cause) => {
  expect(interpretAndCompileTuff(guarded(input))).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});
