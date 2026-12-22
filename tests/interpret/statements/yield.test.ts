import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let x = {\n  if (true) yield 100;\n  0\n};\nx", 100],
  ["let x = { yield 1; 2 }; x", 1],
  ["fn f(b : Bool) : I32 => { if (b) yield 5; 6 }; f(true) + f(false)", 11],
  ["let mut n = 0; let x = { while (true) { n = n + 1; if (n == 3) yield n; } 0 }; x", 3],
  ["let x = { if (false) yield 1U8; 2 }; x", 2],
])("interpretTuff(%p) returns %p (yield)", (input, value) => {
  expect(interpretTuff(input)).toEqual(ok(value));
});

test.each<[string, InterpretTuffReason, string]>([
  // The yield and the final value must have one type.
  ["let x = { yield true; 0 }; x", InterpretTuffReason.TypeMismatch, "the same type"],
  // The final value is a plain number that does not fit the sized type of the yield.
  ["let x = { if (false) yield 1U8; 300 }; x", InterpretTuffReason.Overflow, "outside the range"],
])("interpretTuff(%p) fails with %p (yield)", (input, reason, cause) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});
