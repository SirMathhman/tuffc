import { expect, test } from "bun:test";
import { interpretTuff } from "../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { ok } from "../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let x = 100U8; x is U8", 1],
  ["let x = 100U8; x is I32", 0],
  ["1 is I32", 1],
  ["300 is U8", 0],
  ["true is U8", 0],
  ["1 + 1 is I32", 1],
  ["100U8 is U8 == true", 1],
  ["[1, 2] is [I32; 2]", 1],
  ["[1, 2, 3] is [I32; 2]", 0],
  ["[[1], [2]] is [[I32; 1]; 2]", 1],
  ["[[1], [2]] is [I32; 2]", 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<string>(["1 is Number", "1 is U7", "1 is [U8; 2U8]", "1 is", "let is = 1; is"])(
  "interpretTuff(%p) is a malformed expression",
  (input) => {
    expect(interpretTuff(input)).toMatchObject({
      ok: false,
      error: { reason: InterpretTuffReason.MalformedExpression },
    });
  },
);
