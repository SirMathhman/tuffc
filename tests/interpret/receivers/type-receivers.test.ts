import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const SUM = "let mut sum = 0; for (element in ";

test.each<[string, number]>([
  [`type Alias = [I32; 3]; fn computeSum(&Alias.this) => { ${SUM}Alias.this) { sum += element; } sum }; let array = [1, 2, 3]; array.computeSum()`, 6],
  [`fn computeSum(&[I32; 3].this) => { ${SUM}&[I32; 3].this) { sum += element; } sum }; let array = [1, 2, 3]; array.computeSum()`, 6],
  [`fn computeSum(&[I32; 3].this) => { ${SUM}[I32; 3].this) { sum += element; } sum }; let array = [1, 2, 3]; array.computeSum()`, 6],
  [`fn computeSum(&[I32; 3].this) => { ${SUM}&[I32; 3].this) { sum += element; } sum }; let array = [1, 2, 3]; computeSum(&array)`, 6],
  [`struct Point { x : I32, y : I32 } fn show(&Point.this) => Point.this.x; fn twice(&Point.this) => show(&Point.this) + 1; let p = Point { x : 3, y : 4 }; p.twice()`, 4],
  [`let array = [1, 2, 3]; let mut sum = 0; for (element in array) { sum += element; } sum`, 6],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  [`type Alias = [I32; 3]; fn computeSum(&Alias.this) => { ${SUM}&mut Alias.this) { sum += element; } sum }; 1`, InterpretTuffReason.ReferenceMisuse, "mut"],
  [`fn computeSum(&[I32; 3].this) => 1; let array = [1, 2]; array.computeSum()`, InterpretTuffReason.TypeMismatch, "computeSum"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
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
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  ["let mut x = 0; if (true) { x = 1I32; } else { x = 2U8; } x", InterpretTuffReason.TypeMismatch, "takes a i32 in one branch of an if and a u8"],
  ["let mut x = 0; x = 1I32; x = 2U8; x", InterpretTuffReason.TypeMismatch, "x holds a i32"],
  ["let mut x = 1; x = true; x", InterpretTuffReason.TypeMismatch, "x holds a number"],
])("sized adoption interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
