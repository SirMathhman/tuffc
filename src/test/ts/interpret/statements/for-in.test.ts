import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";

test("a for loop adds each element to the sum", () => {
  expect(interpretAndCompileTuff("let array = [1, 2, 3];\nlet mut sum = 0;\nfor (element in array) {\n  sum += element;\n}\nsum")).toEqual(ok(6));
});

test("the array is still usable after the loop", () => {
  expect(interpretAndCompileTuff("let array = [1, 2, 3]; let mut n = 0; for (element in array) { n += 1; } array[0] + n")).toEqual(ok(4));
});

test("an empty body runs once per element", () => {
  expect(interpretAndCompileTuff("let array = [1, 2]; for (element in array) {} 5")).toEqual(ok(5));
});

test.each<[string, InterpretTuffReason]>([
  ["let array = [1, 2, 3]; for (element in array) { element = 5; } 0", InterpretTuffReason.ImmutableAssignment],
  ["let array = [1, 2, 3]; for (element in array) { array[0] = 5; } 0", InterpretTuffReason.ImmutableAssignment],
  ["let mut sum = 0; for (x in 5) { sum += x; } sum", InterpretTuffReason.TypeMismatch],
  ["let array = [1]; for (element in array) { 1 } 0", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) fails", (input, reason) => {
  expect(interpretAndCompileTuff(input)).toMatchObject({ ok: false, error: { reason } });
});

// Reviewer-provided (follow-up review of a35e482).
test.each([
  "struct S { mut items : [I32; 2] } let mut s = S { items : [1, 2] }; for (x in s.items) { s.items[0] = 5; } 0",
  "let mut a = [[1], [2]]; for (x in a[0]) { a[0][0] = 9; } 0",
  "let mut n = 1; let z = 0; let mut out = &z; for (r in [&n]) { out = r; } n = 5; *out",
])("the loop keeps its borrows: %p", (input) => {
  expect(interpretAndCompileTuff(input)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ReferenceMisuse } });
});

test.each([
  "let mut a = [1, 2]; for (x in a) { let m = &mut a; m[1] = 9; } 0",
  "let mut a = [1, 2]; fn w() : I32 => { let m = &mut a; m[0] = 9; 1 }; for (x in a) { let q = w(); } 0",
])("the body cannot borrow the array with &mut: %p", (input) => {
  expect(interpretAndCompileTuff(input)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ReferenceMisuse } });
});

test("empty nested loops are stopped by the step budget", () => {
  const array = `[${Array(200).fill(1).join(",")}]`;
  const input = `let a = ${array}; for (x in a) { for (y in a) { for (z in a) {} } } 1`;
  expect(interpretAndCompileTuff(input)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.LoopLimit } });
});

// Reviewer-provided, with the reason changed: the second run of the body moves a again, and a use-after-move is
// reported before a borrow conflict (ARCHITECTURE.md, error precedence), so the program is still rejected as a move of a.
test("this cannot move the array the loop borrows", () => {
  expect(interpretAndCompileTuff("struct P { x : I32 } let a = [P { x : 1 }, P { x : 2 }]; for (x in a) { let t = this; 1; } 0")).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.UseAfterMove } });
});

test("a loop body that copies the array it iterates leaves it usable", () => {
  expect(interpretAndCompileTuff("let array = [1, 2, 3]; for (element in array) { let x = array; 1; } 0")).toMatchObject({ ok: true, value: 0 });
});
