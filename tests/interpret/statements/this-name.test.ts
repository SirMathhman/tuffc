import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let x = 1; this.x", 1],
  ["let x = 2; { this.x }", 2],
  ["let mut x = 1; this.x = 3; x", 3],
  ["let x = [1, 2]; this.x[1]", 2],
  ["struct P { x : U8 } let p = P { x : 1U8 }; this.p.x", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  ["let y = 1; this.z", InterpretTuffReason.UnknownIdentifier, "z"],
  ["fn f() : U8 => 1U8; this.f", InterpretTuffReason.UnknownIdentifier, "f"],
  ["let this = 3; this", InterpretTuffReason.MalformedExpression, "where a name is required"],
  ["struct P { x : U8 } let this = P { x : 1U8 }; this.x", InterpretTuffReason.MalformedExpression, "where a name is required"],
  ["let x = 1; this.if", InterpretTuffReason.MalformedExpression, "reserved word"],
  ["let x = 1; this", InterpretTuffReason.MalformedExpression, "reserved word"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
