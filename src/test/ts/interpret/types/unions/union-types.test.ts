import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

const POINT = "struct P { v : U8 | Bool } ";

test.each<[string, number]>([
  ["let x: U8 | Bool = 1U8; x is U8", 1],
  ["let x: U8 | Bool = true; x is Bool", 1],
  ["let x: U8 | Bool = 1; x is U8", 1],
  ["let x: U8 | U16 = 300; x is U16", 1],
  ["let mut x: U8 | Bool = 1U8; x = true; x is Bool", 1],
  ["let x: U8 | Bool = 1U8; let y: U8 | Bool = x; y is U8", 1],
  ["let x: U8 | Bool = 1U8; if (x is U8) (plusU8(x, 1U8)) else 1U8", 2],
  ["let x: U8 | Bool = true; if (x is U8) 1U8 else { let y: Bool = x; 1U8 }", 1],
  ["let a: [U8 | Bool; 2] = [1U8, true]; a[1] is Bool", 1],
  ["let a: [[U8 | Bool; 1]; 2] = [[1U8], [true]]; a[1][0] is Bool", 1],
  ["fn f(x: U8 | Bool) : U8 | Bool => x; f(true) is Bool", 1],
  [`${POINT}let p = P { v : 2U8 }; p.v is U8`, 1],
  ["type B = U8 | Bool; let b: B = true; b is Bool", 1],
  ["type V = U8 | Bool; let x: V | U16 = 1U16; x is U16", 1],
  ["let mut x: U8 | Bool = 1U8; fn f() : Bool => { true }; if (x is U8) { f(); x } else { 0U8 }", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["let x: U8 | U8 = 1U8; x", InterpretTuffReason.MalformedExpression, "lists the same member twice"],
  ["let x: U8 | &U8 = 1U8; x", InterpretTuffReason.MalformedExpression, "has a member that is a reference"],
  ["let x: U8 | Bool = 1U8; x + 1U8", InterpretTuffReason.TypeMismatch, "is used with a union of"],
  ["let x: U8 | Bool = true; !x", InterpretTuffReason.TypeMismatch, "! is used with a union of"],
  ["let x: U8 | U16 = 1; x", InterpretTuffReason.TypeMismatch, "fits 2 members"],
  ["let x: U8 | Bool = 1U8; let y: U8 = x; y", InterpretTuffReason.TypeMismatch, "but the annotation says"],
  ["let mut x: U8 | Bool = 1U8; x = 2U16; x", InterpretTuffReason.TypeMismatch, "but the new value is"],
  ["let a: [U8 | Bool; 2] = [1U8, 2U16]; a[0]", InterpretTuffReason.TypeMismatch, "but the annotation says"],
  ["let mut x: U8 | Bool = 1U8; if (x is U8) { x = 2U8; 1 } else 0", InterpretTuffReason.ImmutableAssignment, "is narrowed by an is test"],
  ["let x: U8 | Bool = 1U8; let r = &mut x; 1", InterpretTuffReason.ReferenceMisuse, "cannot be borrowed with &mut"],
  ["let mut x: U8 | Bool = 1U8; fn f() : Bool => { x = true; true }; if (x is U8) { f(); x } else { 0U8 }", InterpretTuffReason.ImmutableAssignment, "a call made here assigns it"],
  ["let mut x: U8 | Bool = 1U8; fn f() : Bool => { x = true; true }; if (x is U8) { let y = f(); 1 } else 0", InterpretTuffReason.ImmutableAssignment, "a call made here assigns it"],
  ["let mut x: U8 | Bool = 1U8; fn f2() : Bool => { x = true; true }; fn g() : Bool => { f2() }; if (x is U8) { g(); 1 } else 0", InterpretTuffReason.ImmutableAssignment, "a call made here assigns it"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});

test("a union with a struct member holds a number of its other member", () => {
  expect(outcomeOf(interpretAndCompileTuff("struct P { v : U8 } let x: U8 | P = 1U8; if (x is U8) x else 0U8"))).toEqual({ ok: true, value: 1 });
});
