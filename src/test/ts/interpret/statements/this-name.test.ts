import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["let x = 1; this.x", 1],
  ["let x = 2; { this.x }", 2],
  ["let mut x = 1; this.x = 3; x", 3],
  ["let x = [1, 2]; this.x[1]", 2],
  ["struct P { x : U8 } let p = P { x : 1U8 }; this.p.x", 1],
  ["let x = 1; let a = [1, 2]; let t = this; x", 1],
  ["let a = [1, 2]; fn f() : I32 => { let t = this; a[0] }; f()", 1],
  ["fn f() : I32 => { let a = [1, 2]; let t = this; 5 }; f()", 5],
  ["let x = 2; { let y = 1; let t = this; y }", 1],
  ["let x = 3000000000; let y = 1U8; 1U8", 1],
  ["fn f(a: U8) : U8 => { this.a }; f(3U8)", 3],
  ["fn get() : I32 => 100; this.get()", 100],
  ["fn g() : I32 => { fn h() : I32 => 2; fn m() : I32 => h(); m() }; g()", 2],
  ["let r = { fn g() : I32 => 5; this.g() }; r", 5],
  ["fn get() : I32 => 100; fn f() : I32 => { fn h() : I32 => 2; this.h() }; f()", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["let y = 1; this.z", InterpretTuffReason.UnknownIdentifier, "z"],
  ["fn f() : U8 => 1U8; this.f", InterpretTuffReason.UnknownIdentifier, "f"],
  ["let this = 3; this", InterpretTuffReason.MalformedExpression, "where a name is required"],
  ["struct P { x : U8 } let this = P { x : 1U8 }; this.x", InterpretTuffReason.MalformedExpression, "where a name is required"],
  ["let x = 1; this.if", InterpretTuffReason.MalformedExpression, "where a field name is required"],
  ["let x = 1; this", InterpretTuffReason.TypeMismatch, "ends with a struct this"],
  ["let x = 3000000000; let t = this; 1", InterpretTuffReason.Overflow, "outside the range of i32"],
  ["let x = 3000000000; let m = this; 1U8", InterpretTuffReason.Overflow, "outside the range of i32"],
  ["let x = 1U8; fn f(a: U8) : U8 => { this.x }; f(3U8)", InterpretTuffReason.UnknownIdentifier, "x"],
  ["fn get() : I32 => 100; fn f() : I32 => this.get(); f()", InterpretTuffReason.UnknownIdentifier, "get"],
  ["fn g() : I32 => { fn h() : I32 => 2; fn m() : I32 => this.h(); m() }; g()", InterpretTuffReason.UnknownIdentifier, "h"],
  ["fn f() : I32 => this.f(); 1", InterpretTuffReason.UnknownIdentifier, "f"],
  ["let r = { fn g() : I32 => 5; 1 }; this.g()", InterpretTuffReason.UnknownIdentifier, "g"],
  ["fn g() : I32 => 7; fn f(a: I32) : I32 => { this.g() }; f(1)", InterpretTuffReason.UnknownIdentifier, "g"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("this copies an array of copy elements, which stays usable", () => {
  expect(outcomeOf(interpretAndCompileTuff("let array = [1, 2, 3]; let moved = this; array[0]"))).toMatchObject({ ok: true, value: 1 });
});

test("this in a fn copies an array of copy elements, which stays usable", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn f() : I32 => { let a = [1, 2]; let t = this; a[1] }; f()"))).toMatchObject({ ok: true, value: 2 });
});
