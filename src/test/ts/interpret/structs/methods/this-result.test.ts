import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["fn W() => 100; 1", 1],
  ["fn Wrapper() => { out let x = 100; this } let wrapper : Wrapper = Wrapper(); wrapper.x", 100],
  ["fn W() => { out let a = [1, 2]; this } let w : W = W(); w.a[1]", 2],
  ["fn W(a: U8) => { out let x = a; this } let w : W = W(3U8); w.x", 3],
  ["fn W() => { let a = [1, 2]; let m = a; out let x = 1; this } let w : W = W(); w.x", 1],
  ["fn W() => { out let x : U8 = 100U8; this } let w : W = W(); w.x", 100],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn W() => { out let x = 100; this } W()", InterpretTuffReason.TypeMismatch, "ends with a struct W"],
  ["fn W() => { out let x = 100; this } let w : W = W(); w.y", InterpretTuffReason.TypeMismatch, "no field of that name"],
  ["fn W() => { out let x = 1; let x = 2; this } let w : W = W(); w.x", InterpretTuffReason.TypeMismatch, "no field of that name"],
  ["fn W() => { out let a = [1, 2]; this } let w : W = W(); let b = w; w.a[0]", InterpretTuffReason.UseAfterMove, "w was moved"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("an out let declared mut exports a mutable field", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn Pt() => { out let mut x = 1U8; this }; let mut p = Pt(); p.x = 3U8; p.x"))).toEqual({ ok: true, value: 3 });
});

test("two out lets of one fn cannot export the same name", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn Pt() => { out let x = 1U8; out let x = 2U8; this }; Pt().x"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  if (!result.ok) expect(result.error.cause).toContain("two out lets of one fn");
});

test("an out let outside any fn is rejected", () => {
  const result = outcomeOf(interpretAndCompileTuff("out let x = 1U8; 2"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  if (!result.ok) expect(result.error.cause).toContain("outside any fn");
});

test("a nested block whose only content is this exports the out names", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn Pt() => { out let x = 1U8; { this } }; Pt().x"))).toEqual({ ok: true, value: 1 });
});
