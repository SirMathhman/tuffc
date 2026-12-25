import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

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
  ["let a = [1]; let r = &a[0]; let b = a; 0", 0],
  ["let mut a = [1, 2]; let r = &a[0]; let b = a; 1", 1],
  // An array of copy elements is copy, as in Rust, so reading it leaves its name usable.
  ["let a = [1]; let b = a; a[0]", 1],
  ["let a = [1]; let b = a; let c = a; 0", 0],
  ["let a = [1]; let b = [a]; a[0]", 1],
  ["let a = [1]; let c = if (true) a else [2]; a[0]", 1],
  ["let mut a = [[1], [2]]; let x = a[0]; a[1][0]", 2],
  ["let a = [1]; let r = &a; let b = a; r[0]", 1],
  ["let a = [1]; let r = &a; let b = a; let c = r; 0", 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["let mut a = [1]; let r = &a; let b = &a; a = [2]; let c = a; r[0]", InterpretTuffReason.ReferenceMisuse],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

// Reviewer-provided (architectural review of the arrays change). A struct that is not copy is the element that moves,
// so these tests follow the per-element restoration rule, which is pending the user's decision.
test.each<[string, InterpretTuffReason]>([
  ["struct P { x : I32 } let mut a = [P { x : 1 }, P { x : 2 }]; let b = a[1]; a[0] = P { x : 5 }; a[1].x", InterpretTuffReason.UseAfterMove],
  ["struct P { x : I32 } let mut a = [P { x : 1 }, P { x : 2 }]; let x = a[1]; a[1].x", InterpretTuffReason.UseAfterMove],
  ["struct P { x : I32 } let a = [P { x : 1 }, P { x : 2 }]; if (false) { let b = a; } a[0].x", InterpretTuffReason.UseAfterMove],
  ["struct P { x : I32 } let a = [P { x : 1 }]; let mut i = 0; while (i < 2) { let b = a; i += 1; } i", InterpretTuffReason.UseAfterMove],
  ["struct P { x : I32 } let mut a = [[P { x : 1 }], [P { x : 2 }]]; let b = a[1]; a[0][0].x", InterpretTuffReason.UseAfterMove],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

// Borrow rule (reviewer-provided, finding 2): a borrow conflicts only while it is used later.
test.each<[string, InterpretTuffReason]>([
  ["let mut x = 1; let r = &x; x = 2; *r", InterpretTuffReason.ReferenceMisuse],
  ["let mut a = [1, 2]; let r = &a[0]; a[0] = 5; *r", InterpretTuffReason.ReferenceMisuse],
  ["let mut a = [1, 2]; let r = &mut a; let x = a[0]; r[0]", InterpretTuffReason.ReferenceMisuse],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

test("a shared borrow that is not used later does not block a write (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; let r = &x; *r"))).toEqual({ ok: true, value: 1 });
});

test("reassigning the moved element restores the array (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut a = [[1], [2]]; let b = a[1]; a[1] = [5]; a[0][0]"))).toEqual({ ok: true, value: 1 });
});

test("reassigning an element other than the moved one does not restore it (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut a = [[1, 2], [3, 4]]; let b = a[0]; a[0] = [5, 6]; a[0][0] + b[0]"))).toEqual({ ok: true, value: 6 });
});

test("the fix for an element move names that element (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("struct P { x : I32 } let mut a = [P { x : 1 }, P { x : 2 }]; let b = a[1]; a[1].x"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.UseAfterMove } });
  expect(result.ok ? "" : result.error.fix).toContain("a[1] =");
});

// Reviewer-provided (architectural review of e2c4ec3): an array that holds a &mut is not copy, so it moves.
test.each<[string, InterpretTuffReason]>([
  ["let mut x = 1; let a = [&mut x]; let b = a; a[0]", InterpretTuffReason.UseAfterMove],
  ["let mut x = 1; let a = [[&mut x]]; let b = a; a[0]", InterpretTuffReason.UseAfterMove],
  ["let mut x = 1; let a = [&mut x]; let r = &a; let v = *r; 0", InterpretTuffReason.ReferenceMisuse],
  ["let mut x = 1; let r = [&mut x; 2]; 0", InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

test("a &mut read through * of a plain number still succeeds (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; let r = &mut x; let v = *r; v"))).toEqual({ ok: true, value: 1 });
});

// Reviewer-provided (architectural review of e2c4ec3): a * read of a copy value copies it, and leaves the reference usable.
test.each<[string, number]>([
  ["let a = [1]; let r = &a; let v = *r; let w = *r; v[0]", 1],
  ["copy struct P { x : I32 } let p = P { x : 1 }; let r = &p; let v = *r; let w = *r; v.x", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test("a * read of a struct that is not copy is refused before the run (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("struct P { x : I32 } let p = P { x : 1 }; let r = &p; let v = *r; 0"))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ReferenceMisuse } });
});

// A whole write of a struct that is not copy through * is refused before the run, in an unrun branch too, as in Rust.
test.each<[string, InterpretTuffReason]>([
  ["struct P { x : I32 } let mut p = P { x : 1 }; let r = &mut p; *r = P { x : 2 }; 0", InterpretTuffReason.ReferenceMisuse],
  ["struct P { x : I32 } let mut p = P { x : 1 }; let r = &mut p; if (false) { *r = P { x : 2 }; } 0", InterpretTuffReason.ReferenceMisuse],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

// Reviewer-provided (architectural review of b6e0976): a ! on a reference is refused before the run, in an unrun branch too.
test("a ! on a reference in an unrun branch is refused before the run (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let b = true; let r = &b; if (false) { !r } else { 0 }"))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ReferenceMisuse } });
});
