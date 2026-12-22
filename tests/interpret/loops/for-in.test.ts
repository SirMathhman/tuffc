import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test("a for loop adds each element to the sum", () => {
  expect(interpretTuff("let array = [1, 2, 3];\nlet mut sum = 0;\nfor (element in array) {\n  sum += element;\n}\nsum")).toEqual(ok(6));
});

test("the array is still usable after the loop", () => {
  expect(interpretTuff("let array = [1, 2, 3]; let mut n = 0; for (element in array) { n += 1; } array[0] + n")).toEqual(ok(4));
});

test("an empty body runs once per element", () => {
  expect(interpretTuff("let array = [1, 2]; for (element in array) {} 5")).toEqual(ok(5));
});

test.each<[string, InterpretTuffReason]>([
  ["let array = [1, 2, 3]; for (element in array) { element = 5; } 0", InterpretTuffReason.ImmutableAssignment],
  ["let array = [1, 2, 3]; for (element in array) { let x = array; 1; } 0", InterpretTuffReason.UseAfterMove],
  ["let array = [1, 2, 3]; for (element in array) { array[0] = 5; } 0", InterpretTuffReason.ReferenceMisuse],
  ["let mut sum = 0; for (x in 5) { sum += x; } sum", InterpretTuffReason.TypeMismatch],
  ["let array = [1]; for (element in array) { 1 } 0", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) fails", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
