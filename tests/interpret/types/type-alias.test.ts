import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const POINT = "struct P { x : I32 } ";

test.each<[string, number]>([
  ["type Byte = U8; let x: Byte = 5U8; x", 5],
  ["type Byte = U8; let x = 5U8; x is Byte", 1],
  ["type Pair = [I32; 2]; let p: Pair = [1I32, 2I32]; p[1]", 2],
  [`${POINT}type Q = P; let q: Q = P { x : 3 }; q.x`, 3],
  ["type A = U8; type B = A; let x: B = 4U8; x", 4],
  ["type N = I32; fn id(p: N) : N => p; id(7I32)", 7],
  ["type Byte = U8; { type B = Byte; let x: B = 1U8; x }", 1],
  ["type Byte = U8; let x: Byte = 1U8; let y: U8 = x; y", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string]>([
  ["type A = A; 1"],
  ["type A = U8; type A = I32; 1"],
  [`${POINT}type P = U8; 1`],
  ["type B = U8; { type B = U8; 1 } let x: B = 1U8; x"],
  ["let type = 1; type"],
  ["type B = U8 1"],
  ["type B U8; 1"],
  [`${POINT}type Q = P; Q { x : 1 }.x`],
])("interpretTuff(%p) is a malformed expression", (input) => {
  expect(interpretTuff(input)).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("an alias keeps its type, so a different sized type is a mismatch", () => {
  expect(interpretTuff("type B = U8; let x: B = 1U8; let y: U16 = x; y")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});
