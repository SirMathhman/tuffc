import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

const HOLDER = "struct P { mut r : &I32 } ";

test.each<[string, number]>([
  ["let x = 1I32; let r: &I32 = &x; *r", 1],
  ["let mut x = 1I32; let m: &mut I32 = &mut x; *m = 5I32; x", 5],
  ["let mut x = 1I32; let r: &I32 = &mut x; *r", 1],
  ["let x = 1I32; let r = &x; let s: &&I32 = &r; **s", 1],
  ["fn get(p: &I32) : I32 => *p; let x = 3I32; let r = &x; plusI32(get(r), get(&x))", 6],
  ["fn set(p: &mut I32) : I32 => { *p = 9I32; 0 }; let mut x = 1I32; let z = set(&mut x); x", 9],
  ["fn id(p: &I32) : &I32 => p; let x = 3I32; *id(&x)", 3],
  ["fn second(p: &[I32; 2]) : &I32 => &p[1]; let a = [1I32, 2I32]; *second(&a)", 2],
  ["let x = 1I32; let r = &x; r is &I32", 1],
  ["let mut x = 1I32; let r = &mut x; r is &I32", 1],
  ["let x = 1I32; let r = &x; r is &mut I32", 0],
  ["let x = 1I32; let r = &x; r is I32", 0],
  [`${HOLDER}let x = 2I32; let p = P { r : &x }; *p.r`, 2],
  [`${HOLDER}let x = 2I32; let y = 7I32; let mut p = P { r : &x }; p.r = &y; *p.r`, 7],
  [`${HOLDER}let mut x = 2I32; let p = P { r : &x }; x = 3I32; x`, 3],
  ["let x = 1; let y = 2; let a = [&x, &y]; *a[0] + *a[1]", 3],
  ["let mut x = 1I32; let a: [&mut I32; 1] = [&mut x]; *a[0] = 4I32; x", 4],
  ["let x = 1; let y = 2; let mut r = &x; r = &y; *r", 2],
  ["let x = 5; let y = if (true) &x else &x; *y", 5],
  ["let x = 5; let y = { &x }; *y", 5],
  ["struct Q { mut v : I32 } struct H { q : &mut Q } let mut q = Q { v : 1 }; let h = H { q : &mut q }; h.q.v = 8I32; q.v", 8],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["let mut x = 1I32; let r: &I32 = &mut x; *r = 2I32; x", InterpretTuffReason.ImmutableAssignment],
  ["let x = 1I32; let r: &mut I32 = &x; 0", InterpretTuffReason.TypeMismatch],
  ["let x = 1; let r: &U8 = &x; 0", InterpretTuffReason.TypeMismatch],
  ["struct Q { mut v : I32 } struct H { q : &Q } let mut q = Q { v : 1 }; let h = H { q : &q }; h.q.v = 8I32; q.v", InterpretTuffReason.ImmutableAssignment],
  ["fn id(p: &I32) : &I32 => p; let mut x = 3I32; let r = id(&x); x = 4I32; *r", InterpretTuffReason.ReferenceMisuse],
  [`${HOLDER}let mut x = 2I32; let p = P { r : &x }; x = 3I32; *p.r`, InterpretTuffReason.ReferenceMisuse],
  ["let mut x = 1; let a = [&x]; x = 2; *a[0]", InterpretTuffReason.ReferenceMisuse],
  ["let mut x = 1; let a = 0; let mut r = &a; { let m = &mut r; *m = &x; } x = 2; *r", InterpretTuffReason.ReferenceMisuse],
  ["let mut x = 1I32; fn f() : &I32 => &x; let r = f(); x = 2I32; *r", InterpretTuffReason.ReferenceMisuse],
  ["fn bad(p: I32) : &I32 => &p; 0", InterpretTuffReason.ReferenceMisuse],
  ["fn bad() : &I32 => { let y = 1I32; &y }; 0", InterpretTuffReason.ReferenceMisuse],
  [`${HOLDER}let p = { let x = 2I32; P { r : &x } }; 0`, InterpretTuffReason.ReferenceMisuse],
  ["let y = 0; let mut r = &y; { let x = 1; r = &x; } 0", InterpretTuffReason.ReferenceMisuse],
  ["let y = 0; let mut r = &y; if (true) { let x = 1; r = &x; } 0", InterpretTuffReason.ReferenceMisuse],
  ["let y = 0; let mut r = &y; while (false) { let x = 1; r = &x; } 0", InterpretTuffReason.ReferenceMisuse],
  ["fn f(r: &mut &I32, v: &I32) : I32 => { *r = v; 0 }; let a = 1I32; let mut r = &a; { let b = 2I32; let z = f(&mut r, &b); } *r", InterpretTuffReason.ReferenceMisuse],
  ["fn f(r: &mut &I32) : I32 => { let l = 1I32; *r = &l; 0 }; 0", InterpretTuffReason.ReferenceMisuse],
  ["let o = 1I32; let mut s = &o; fn f(p: &I32) : I32 => { s = p; 0 }; 0", InterpretTuffReason.ReferenceMisuse],
  ["let x = 1; let r = &x; r + 1", InterpretTuffReason.ReferenceMisuse],
  ["let x = 1; let r = &x; !r", InterpretTuffReason.ReferenceMisuse],
  ["let x = 1; let r = &x; match (r) { case _ => 1; }", InterpretTuffReason.ReferenceMisuse],
  ["let x = 1; &x", InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason } });
});

test("a reference inside an array reads the array it points to, and a copy of the array stays usable", () => {
  expect(outcomeOf(interpretAndCompileTuff("let a = [1]; let r = [&a]; let b = a; let v = *r[0]; 0"))).toMatchObject({ ok: true, value: 0 });
});
