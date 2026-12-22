import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let x : U8 = 100U8; x is U8", 1],
  ["let x: U8 = 1; x is U8", 1],
  ["let x: U8 = 255; x", 255],
  ["let x: U8 = 1U8; x + 1U8", 2],
  ["let x: [I32; 2] = [1, 2]; x[1]", 2],
  ["let x: [I32; 2] = [1, 2]; x is [I32; 2]", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["let x: U8 = 300; x", InterpretTuffReason.Overflow],
  ["let x: U8 = 100U16; x", InterpretTuffReason.TypeMismatch],
  ["let x: [I32; 2] = [1, 2, 3]; x[0]", InterpretTuffReason.TypeMismatch],
  ["let x: U7 = 1; x", InterpretTuffReason.MalformedExpression],
  ["let x: U8 1; x", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
