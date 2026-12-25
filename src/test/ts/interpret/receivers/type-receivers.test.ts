import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

const SUM = "let mut sum = 0; for (element in ";

test.each<[string, number]>([
  [`type Alias = [I32; 3]; fn computeSum(&Alias.this) => { ${SUM}Alias.this) { sum = plusI32(sum, element); } sum }; let array = [1, 2, 3]; array.computeSum()`, 6],
  [`fn computeSum(&[I32; 3].this) => { ${SUM}&[I32; 3].this) { sum = plusI32(sum, element); } sum }; let array = [1, 2, 3]; array.computeSum()`, 6],
  [`fn computeSum(&[I32; 3].this) => { ${SUM}[I32; 3].this) { sum = plusI32(sum, element); } sum }; let array = [1, 2, 3]; array.computeSum()`, 6],
  [`fn computeSum(&[I32; 3].this) => { ${SUM}&[I32; 3].this) { sum = plusI32(sum, element); } sum }; let array = [1, 2, 3]; computeSum(&array)`, 6],
  [`struct Point { x : I32, y : I32 } fn show(&Point.this) => Point.this.x; fn twice(&Point.this) => plusI32(show(&Point.this), 1); let p = Point { x : 3, y : 4 }; p.twice()`, 4],
  [`let array = [1, 2, 3]; let mut sum = 0; for (element in array) { sum += element; } sum`, 6],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`type Alias = [I32; 3]; fn computeSum(&Alias.this) => { ${SUM}&mut Alias.this) { sum += element; } sum }; 1`, InterpretTuffReason.ReferenceMisuse, "mut"],
  [`fn computeSum(&[I32; 3].this) => 1; let array = [1, 2]; array.computeSum()`, InterpretTuffReason.TypeMismatch, "computeSum"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, number]>([
  ["let mut x = 0; { x = 2I32; } x", 2],
  ["let mut x = 0; let mut i = 0; while (i < 1) { x = 3I32; i += 1; } x", 3],
  ["let mut x = 0; if (true) { x = 1I32; } x", 1],
  ["let mut x = 0; if (false) { x = 1I32; } x", 0],
  ["let mut x = 0; if (true) { x = 1I32; } else { x = 2I32; } x", 1],
  ["let mut x = 0; x = 1I32; x = 2; x", 2],
])("sized adoption interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["let mut x = 0; if (true) { x = 1I32; } else { x = 2U8; } x", InterpretTuffReason.TypeMismatch, "in one place and"],
  ["let mut x = 0; x = 1I32; x = 2U8; x", InterpretTuffReason.TypeMismatch, "x holds a i32"],
  ["let mut x = 1; x = true; x", InterpretTuffReason.TypeMismatch, "x holds a number"],
])("sized adoption interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("a shadowing name does not give its type to the outer one", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; { let x = 1U8; } x = 2I32; x"))).toEqual({ ok: true, value: 2 });
});

test.each([
  "let mut x = 0; let y = { x = 1U8; 0 }; if (false) { x = 2I32; } x",
  "let mut x = 0; fn f() : I32 => { x = 1U8; 0 }; if (false) { x = 2I32; } x",
])("an assignment inside a body adopts too: %p", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
});

test("elements read through a shared receiver keep their sized type", () => {
  const input = "fn s(&[I32; 2].this) => { let mut sum = 0; for (e in [I32; 2].this) { sum += e; } sum }; let a = [2000000000, 2000000000]; a.s()";
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});

test.each<[string, number]>([
  ["fn dbl(I32.this) => timesI32(I32.this, 2I32); let n = 5I32; n.dbl()", 10],
  ["fn no(Bool.this) => !Bool.this; true.no()", 0],
  ["struct B<T> { v : T } fn get(&B<I32>.this) => B<I32>.this.v; let b = B<I32> { v : 1 }; b.get()", 1],
  ["namespace N { out struct P { x : I32 } } fn g(&N::P.this) => N::P.this.x; let p = N::P { x : 1 }; p.g()", 1],
])("the body names its receiver: %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test("an element is written through a bracketed receiver", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn z(&mut [I32; 2].this) => { [I32; 2].this[0] = 9; 1 }; let mut a : [I32; 2] = [1, 2]; let q = a.z(); a[0]"))).toEqual({ ok: true, value: 9 });
});

test("a receiver of another element type is named as the problem", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn z(&mut [I32; 2].this) => 1; let mut a = [1, 2]; a.z()"));
  expect(result).toMatchObject({ ok: false, error: { cause: expect.stringContaining("&mut array of i32") } });
});
