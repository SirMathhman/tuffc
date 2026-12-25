import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["fn Wrapper() => { out fn get() => 100; this } let wrapper : Wrapper = Wrapper(); wrapper.get()", 100],
  ["fn W() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let x : I32 = 2; out fn add(out n: I32) => plusI32(x, n); this } let w : W = W(); w.add(5)", 7],
  ["fn W() => { out let a = [1, 2]; out fn second() => a[1]; this } let w : W = W(); w.second()", 2],
  ["fn W() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let x : I32 = 2; out fn add(out n: I32) => plusI32(x, n); this } let w : W = W(); let n = w.add(5); n", 7],
  ["fn W() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let x : I32 = 2; out fn add(n: I32) => plusI32(x, n); this } let w : W = W(); w.add(5)", 7],
  ["fn W() => { out fn get() : I32 => 100; this } let w : W = W(); w.get()", 100],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn W() => { out let a = [1, 2]; out fn first() => a[0]; this } let w : W = W(); let b = w; w.first()", InterpretTuffReason.UseAfterMove, "w was moved"],
  ["out fn get() => 100; 1", InterpretTuffReason.MalformedExpression, "outside any fn"],
  ["fn W() => { out fn get() => 100; out fn get() => 2; this } let w : W = W(); w.get()", InterpretTuffReason.MalformedExpression, "two out fns of one fn"],
  ["fn W() => { out fn get() => 100; this } let w : W = W(); w.nope()", InterpretTuffReason.UnknownIdentifier, "w.nope"],
  ["fn W() => { out fn get() => 100; this } let w : W = W(); get()", InterpretTuffReason.UnknownIdentifier, "no function named"],
  ["fn W() => { out let x = 2; out fn get() => y; this } let w : W = W(); w.get()", InterpretTuffReason.UnknownIdentifier, "no binding named \"y\""],
  ["fn W() => { out let x : I32 = 2; out fn r() => &x; this } let w : W = W(); w.r()", InterpretTuffReason.TypeMismatch, "is a reference, which a method cannot return"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("a method body cannot read a name of the fn that calls it", () => {
  const result = outcomeOf(interpretAndCompileTuff("let z = 5U8; fn Pt() => { out let x = 1U8; out fn f() => z + x; this }; let p = Pt(); p.f()"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.UnknownIdentifier } });
});

test("a method body cannot read a caller's block-local name at run time", () => {
  const result = outcomeOf(interpretAndCompileTuff("let z = 5U8; fn Pt() => { out let x = 1U8; out fn f() => z; this }; let p = Pt(); { let z = 9U8; p.f() }"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.UnknownIdentifier } });
});

test("a method body reads only the out names, even when the caller has a same-named block local", () => {
  expect(outcomeOf(interpretAndCompileTuff("let z = 5U8; fn Pt() => { out let x = 1U8; out fn f() => x; this }; let p = Pt(); { let z = 9U8; p.f() }"))).toEqual({ ok: true, value: 1 });
});

test("a field and a method cannot share a name", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn Pt() => { out let x = 1U8; out fn x() => 2U8; this }; let p = Pt(); p.x()"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  if (!result.ok) expect(result.error.cause).toContain("both a field and a method");
});
