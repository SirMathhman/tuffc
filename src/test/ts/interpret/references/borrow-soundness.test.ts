import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

// Reviewer-provided (architectural review of the reference types change).
test.each<[string, InterpretTuffReason]>([
  // A function declaration does not replace outer loans.
  ["let o=1I32; let mut s=&o; { let l=5I32; s=&l; fn f() : I32 => { s=&o; 0 }; } *s", InterpretTuffReason.ReferenceMisuse],
  ["let y=2I32; let mut o=1I32; let mut s=&o; fn f() : I32 => { s=&y; 0 }; o=5I32; *s", InterpretTuffReason.ReferenceMisuse],
  // Calls replay what a function does with captured names.
  ["let x0=0; let mut x=1; let r=&x; fn f() : I32 => *r; x=2; f()", InterpretTuffReason.ReferenceMisuse],
  ["let a=1I32; let mut x=2I32; let mut s=&a; fn f() : &I32 => s; s=&x; let r=f(); x=9I32; *r", InterpretTuffReason.ReferenceMisuse],
  ["let a=1I32; let mut s=&a; let mut x=2I32; fn f() : I32 => { s=&x; 0 }; s=&a; let z=f(); x=9I32; *s", InterpretTuffReason.ReferenceMisuse],
  ["let mut x=1; fn f() : I32 => { x=2; 0 }; let r=&x; let z=f(); *r", InterpretTuffReason.ReferenceMisuse],
  ["let a=1I32; let mut x=2I32; let mut r=&a; fn f(p: &mut &I32) : I32 => { *p=&x; 0 }; let z=f(&mut r); x=9I32; *r", InterpretTuffReason.ReferenceMisuse],
  ["let a=1I32; let mut r=&a; { let l=2I32; fn f(p: &mut &I32) : I32 => { *p=&l; 0 }; let z=f(&mut r); } *r", InterpretTuffReason.ReferenceMisuse],
  // A &mut nested inside an argument can receive references.
  ["struct H { m : &mut &I32 } fn f(h: H, v: &I32) : I32 => { *h.m=v; 0 }; let a=1I32; let mut r=&a; { let b=2I32; let z=f(H { m : &mut r }, &b); } *r", InterpretTuffReason.ReferenceMisuse],
  ["fn f(h: [&mut &I32; 1], v: &I32) : I32 => { *h[0]=v; 0 }; let a=1I32; let mut r=&a; { let b=2I32; let z=f([&mut r], &b); } *r", InterpretTuffReason.ReferenceMisuse],
  ["fn f(q: &&mut &I32, v: &I32) : I32 => { **q=v; 0 }; let a=1I32; let mut r=&a; let m=&mut r; { let b=2I32; let z=f(&m, &b); } *r", InterpretTuffReason.ReferenceMisuse],
  // A reference to a reference sees later writes through a &mut.
  ["let y=1; let mut x=2; let mut r=&y; let s=&r; let m=&mut r; *m=&x; x=9; **s", InterpretTuffReason.ReferenceMisuse],
  ["let x=1I32; let mut y=2I32; let mut a=[&x]; let s=&a; let m=&mut a; m[0]=&y; y=9I32; *s[0]", InterpretTuffReason.ReferenceMisuse],
  // Loops run to a fixed point.
  ["let x=1; let y=2; let mut x2=3; let mut a=&y; let mut b=&y; let mut c=&y; let mut i=0; while (i<3) { c=b; b=a; a=&x2; i+=1; } x2=9; *c", InterpretTuffReason.ReferenceMisuse],
  // Array lengths are kept behind references.
  ["let a=[1,2]; let b=[3]; let mut r=&a; r=&b; r[1]", InterpretTuffReason.TypeMismatch],
  ["let a=[1,2]; let b=[3]; let mut r=&a; let m=&mut r; *m=&b; r[1]", InterpretTuffReason.TypeMismatch],
  // Writes through * are checked before running.
  ["let mut a=1I32; let r=&mut a; if (false) { *r = true; } 2", InterpretTuffReason.TypeMismatch],
  ["let a=1; let r=&a; if (false) { *r = 2; } 2", InterpretTuffReason.ImmutableAssignment],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

// Reviewer-provided: &mut is accepted as & everywhere, and sibling branches do not share bindings.
test.each<[string, number]>([
  ["let mut x=1I32; let y=2I32; let r: &I32 = if (true) &mut x else &y; *r", 1],
  ["let mut x=1I32; let y=2I32; let r: &I32 = match (1) { case 1 => &mut x; case _ => &y; }; *r", 1],
  ["let mut x=1I32; let y=2I32; let mut a=[&y]; a=[&mut x]; *a[0]", 1],
  ["let mut x=1; if (false) { let r=&x; x=2; } else { let r=&x; let z=*r; } x", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

// Reviewer-provided: & as the operand of an operator says so.
test.each<[string]>([["let x=true; x && &x"], ["let x=1; let r=&x; let s=&&r; **s"]])(
  "interpretTuff(%p) is a malformed expression that mentions references",
  (input) => {
    const result = outcomeOf(interpretAndCompileTuff(input));

    expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
    expect(result.ok ? "" : result.error.fix).toContain("reference");
  },
);
