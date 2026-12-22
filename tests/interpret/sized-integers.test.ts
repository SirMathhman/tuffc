import { expect, test } from "bun:test";
import { interpretTuff } from "../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { ok } from "../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let x = 100U8; x", 100],
  ["200U8 + 55U8", 255],
  ["10U8 / 3U8", 3],
  ["3I8 - 5I8", -2],
  ["65535U16 - 65534U16", 1],
  ["let mut x = 0U32; x = 4294967295U32; x", 4294967295],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["256U8", InterpretTuffReason.Overflow],
  ["200U8 + 100U8", InterpretTuffReason.Overflow],
  ["1U8 - 2U8", InterpretTuffReason.Overflow],
  ["1U8 + 1", InterpretTuffReason.TypeMismatch],
  ["1U8 + 1U16", InterpretTuffReason.TypeMismatch],
  ["1U8 < 2", InterpretTuffReason.TypeMismatch],
  ["let mut x = 0U8; x = 1; x", InterpretTuffReason.TypeMismatch],
  ["100U8x", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
