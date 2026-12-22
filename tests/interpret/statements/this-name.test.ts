import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let x = 1; this.x", 1],
  ["let x = 2; { this.x }", 2],
  ["let mut x = 1; this.x = 3; x", 3],
  ["let x = [1, 2]; this.x[1]", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test("interpretTuff(this.z) fails when no z is in scope", () => {
  const result = interpretTuff("let y = 1; this.z");
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.UnknownIdentifier } });
  if (!result.ok) expect(result.error.cause).toContain("z");
});
