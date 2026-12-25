import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { Relation, TypeKind, type SizedType } from "../../../../main/ts/core/syntax/base/ast.ts";
import { annotateArgument } from "../../../../main/ts/core/semantics/state/scope.ts";
import { literalKind } from "../../../../main/ts/core/semantics/types/base/kinds.ts";
import { parameterHolder } from "../../../../main/ts/core/semantics/types/refinement/refinement.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import type { HostFns } from "../../../../main/ts/core/semantics/state/scope.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

test("a let with a refinement gives its literal value", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x : I32 != 0 = 100; x"))).toEqual({ ok: true, value: 100 });
});

test.each<[string, number]>([
  ["let x : I32 == 5 = 5; x", 5],
  ["let x : I32 < 10 = 3; x", 3],
  ["let x : I32 <= 3 = 3; x", 3],
  ["let x : I32 > 0 = 1; x", 1],
  ["let x : I32 >= 0 = 0; x", 0],
  ["let x : I32 > -5 = 4; x", 4],
  ["let x : U8 != 0 = 255; x", 255],
  ["let x : U8 >= 0 = 1; x", 1],
  ["let x : I32 != 0 = if (true) 1 else 2; x", 1],
  ["let x : I32 != 0 = { yield 1; 2 }; x", 1],
])("%s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(source)))).toEqual({ ok: true, value });
});

test.each<[string, string]>([
  ["let x : I32 != 0 = 0; x", "0 is not allowed by I32 != 0"],
  ["let x : I32 < 10 = 10; x", "10 is not allowed by I32 < 10"],
  ["let x : I32 > 0 = 0; x", "0 is not allowed by I32 > 0"],
  ["let x : I32 != 0 = if (true) 1 else 0; x", "0 is not allowed by I32 != 0"],
  ["let y = 5; let x : I32 != 0 = y; x", "is not refined"],
  ["let x : I32 != 0 = { yield 0; 1 }; x", "a yield in the block"],
  ["let y = 5; let x : I32 != 0 = { yield y; 1 }; x", "a yield in the block"],
  ["let y = 0; fn f() : I32 => { let x : I32 != 0 = { if (y == 0) { yield y; } 1 }; x } f()", "a yield in the block"],
  ["let x : I32 > 0 = 1; fn f() : I32 => { let y : I32 > 0 = match ([0I32]) { case [x] => x; }; y } f()", "is not refined"],
  ["struct P { x : I32 } let x : I32 > 0 = 1; fn f() : I32 => { let y : I32 > 0 = match (P { x : 0I32 }) { case { x } => x; }; y } f()", "is not refined"],
  ["let x : I32 != 0 = 5; let y : I32 > 0 = x; y", "does not imply"],
  ["type N = I32; let x : N != 0 = 0; x", "0 is not allowed by I32 != 0"],
  ["let x : U8 > -5 = 5; x", "outside the range of U8"],
  ["let x : U8 < 1000 = 5; x", "outside the range of U8"],
  ["let mut x : I32 != 0 = 1; x = 0; x", "cannot take yet"],
  ["let mut x : U8 < 10 = 9; x += 5U8; x", "cannot take yet"],
  ["let mut x : I32 != 0 = 1; let r = &mut x; *r = 0; x", "cannot take yet"],
  ["let x : Char != 0 = 'a'; x", "refinement"],
  ["let x : &I32 != 0 = 0; x", "refinement"],
])("%s is an error that says %p", (source, text) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.message.includes(text)).toBe(true);
});

test("a let without a refinement is unchanged", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x : I32 = 0; x"))).toEqual({ ok: true, value: 0 });
});

test.each<[string, number]>([
  ["let x : I32 != 0 = 5; let y : I32 != 0 = x; y", 5],
  ["let x : I32 > 5 = 6; let y : I32 != 0 = x; y", 6],
  ["let x : I32 > 0 = 1; let y : I32 > 0 = x; y", 1],
  ["let x : I32 == 5 = 5; let y : I32 != 0 = x; y", 5],
  ["let x : I32 != 3 = 4; let y : I32 != 3 = x; y", 4],
  ["let x : U8 < 10 = 9; let y : U8 < 20 = x; y", 9],
])("%s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(source)))).toEqual({ ok: true, value });
});

test.each<[string, string]>([
  ["let x : I32 != 0 = 5; let y : I32 > 0 = x; y", "does not imply"],
  ["let x : I32 != 3 = 4; let y : I32 != 4 = x; y", "does not imply"],
  ["let x : U8 < 20 = 9; let y : U8 < 10 = x; y", "does not imply"],
  ["let y = 5; let x : I32 != 0 = y; x", "is not refined"],
  ["let x : I32 != 0 = 5; let x = 0; let y : I32 != 0 = x; y", "is not refined"],
  ["let x : I32 != 0 = 5; fn f(x : I32) : I32 => { let y : I32 != 0 = x; y } f(0)", "is not refined"],
  ["let x : I32 != 0 = 5; let y : I32 != 0 = { let x = 0; x }; y", "is a name in a block"],
  ["let x : I32 != 0 = 5; let y : I32 != 0 = x + 0; y", "not a number literal or a refined name"],
])("%s is refused: %p", (source, text) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.message.includes(text)).toBe(true);
});

test.each<[string, number]>([
  ["let x : I32 > 0 = 1; let y : I32 > 0 = match (0) { case 0 => x; case _ => 1; }; y", 1],
  ["let x : U8 != 0 = 1; let y : U8 > 0 = x; y", 1],
  ["let x : U8 != 255 = 1; let y : U8 < 255 = x; y", 1],
  ["let x : I32 > 5 = 6; let y : I32 != 0 = x; y", 6],
])("%s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(source)))).toEqual({ ok: true, value });
});

test.each<[string, number]>([
  ["let y : I32 = 5; if (y != 0I32) { let x : I32 != 0 = y; x } else 0I32", 5],
  ["let y : I32 = 5; if (y is I32 != 0) { let x : I32 != 0 = y; x } else 0I32", 5],
  ["let y : I32 = 5; if (y > 0I32 && y < 10I32) { let x : I32 > 0 = y; x } else 0I32", 5],
  ["let y : I32 = 0; if (y != 0I32) 1I32 else { let x : I32 == 0 = y; x }", 0],
  ["let y : I32 = 5; if (0I32 < y) { let x : I32 > 0 = y; x } else 0I32", 5],
  ["let y : I32 = 5; if (!(y == 0I32)) { let x : I32 != 0 = y; x } else 0I32", 5],
  ["let y : I32 = 0; if (y is I32 != 1) 1I32 else 2I32", 1],
  ["let y : U8 = 5; if (y != 0U8) { let x : U8 != 0 = y; x } else 0U8", 5],
])("%s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(source)))).toEqual({ ok: true, value });
});

test.each<[string, string]>([
  ["let y : I32 = 5; if (y != 0I32) { let x : I32 > 0 = y; x } else 0I32", "does not imply"],
  ["let mut y : I32 = 5; if (y != 0I32) { let x : I32 != 0 = y; x } else 0I32", "is not refined"],
  ["let y : I32 = 5; if (y == 0I32 || y == 1I32) { let x : I32 != 0 = y; x } else 0I32", "is not refined"],
  ["let y = 5; if (y != 0) { let x : I32 != 0 = y; x } else 0", "is not refined"],
  ["let y : I32 = 0; if (y is I32 != 0) 1I32 else { let x : I32 != 0 = y; x }", "is not refined"],
  ["let y : I32 = 5; if (y != 0I32) { let y = 0I32; let x : I32 != 0 = y; x } else 0I32", "is not refined"],
])("%s is refused: %p", (source, text) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.message.includes(text)).toBe(true);
});

test.each<[string, number]>([
  ["let u : I32 | Bool = 3I32; if (u is I32 != 0) { let x : I32 != 0 = u; x } else 0I32", 3],
  ["let y : I32 = 5; let x : I32 != 0 = if (y != 0I32) y else 1I32; x", 5],
  ["let y : I32 = 5; let x : I32 != 0 = if (y == 0I32) 1I32 else y; x", 5],
  ["let y : I32 = 5; if (y > 0I32 && y < 10I32) { let x : I32 < 10 = y; x } else 0I32", 5],
  ["let y : I32 = 5; if (y >= 5I32 && y != 7I32) { let x : I32 != 7 = y; x } else 0I32", 5],
  ["let y : I32 > 5 = 6; if (y != 10I32) { let x : I32 > 0 = y; x } else 0I32", 6],
])("%s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(source)))).toEqual({ ok: true, value });
});

test.each<[string, string]>([
  ["let u : I32 | Bool = 0I32; fn f() => { if (u is I32 != 0) 1 else { let b : Bool = u; 2 } } 7", "is a union of"],
  ["let mut u : I32 | Bool = 3I32; if (u is I32 != 0) { let x : I32 != 0 = u; x } else 0I32", "is not refined"],
  ["let y : I32 = 5; let x : I32 != 0 = if (y > 0I32) 1I32 else y; x", "does not imply"],
  ["let y : U8 = 5; fn f() => { if (y is I32 > 300) { let x : U8 == 0 = y; x } else 2U8 } 7", "is not refined"],
  ["let y : U8 = 5; if (y is U8 > -5) 1 else 2", "outside the range of U8"],
])("%s is refused: %p", (source, text) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.message.includes(text)).toBe(true);
});

test.each<[string, number]>([
  ["struct S { x : I32 != 0 } let s = S { x : 5I32 }; 1I32", 1],
  ["struct S { x : I32 != 0 } let y : I32 != 0 = 4I32; let s = S { x : y }; 1I32", 1],
  ["struct S { x : I32 != 0, y : I32 } let s = S { y : 2I32, x : 3I32 }; s.y", 2],
  ["struct S { x : I32 != 0 } let s = S { x : if (true) 1I32 else 2I32 }; 1I32", 1],
])("%s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(source)))).toEqual({ ok: true, value });
});

test.each<[string, string]>([
  ["struct S { x : I32 != 0 } let s = S { x : 0I32 }; 1I32", "0 is not allowed by I32 != 0"],
  ["struct S { x : I32 != 0 } let y = 4I32; let s = S { x : y }; 1I32", "is not refined"],
  ["struct S { x : I32 != 0 } let s = S { x : 5I32 }; let y : I32 != 0 = s.x; y", "not a number literal or a refined name"],
  ["struct S { mut x : I32 != 0 } 1I32", "cannot take yet"],
  ["struct S { x : I32 > 5 } let s = S { x : 1I32 }; 2I32", "1 is not allowed by I32 > 5"],
  ["struct S { x : I32 != 0 } let s = S { x : 0I32 }; 1I32", 'for the field "x"'],
  ["struct S { x : Char != 0 } 1I32", '"," or "}" is required after the type'],
  ["let x : Char != 0 = 'a'; x", '"=" is required after the type'],
])("%s is refused: %p", (source, text) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.message.includes(text)).toBe(true);
});

test.each<string>([
  // A refined value read from a struct moved out of its name is still a use after the move, as a plain value is.
  "let mut n = 0I32; struct D { id : I32 } fn drop(D.this) => { n = plusI32(timesI32(n, 10I32), D.this.id); } struct S { x : I32 != 0, d : D } fn f() => { let y : I32 != 0 = 4I32; let s = S { x : y, d : D { id : 1I32 } }; let t = s; s.d.id } plusI32(timesI32(f(), 100I32), n)",
  "struct P { a : I32 } let y : I32 != 0 = 4I32; let s = { let z : I32 != 0 = y; P { a : 1I32 } }; let t = s; s.a",
  "struct S { x : I32 != 0, r : &mut I32 } let mut v = 1I32; fn f() => { let y : I32 != 0 = 4I32; let s = S { x : y, r : &mut v }; let t = s; *s.r = 5I32; *t.r } f()",
])("a refined value moved with its struct is refused as a use after the move: %s", (source) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  expect(!result.ok && result.error.reason).toBe(InterpretTuffReason.UseAfterMove);
});

test.each<[string, unknown, number | string]>([
  // A field of a host result is checked against the field's refinement, as a field of a struct literal is.
  ["struct P { x : I32 != 0 } extern fn h() : P; h().x", { x: 3 }, 3],
  ["struct P { x : I32 != 0 } extern fn h() : [P; 1]; h()[0].x", [{ x: 7 }], 7],
])("a host result of %p for %s gives %p or its error", (source, result, expected) => {
  const hosts: HostFns = { h: () => result };
  const outcome = outcomeOf(interpretAndCompileTuff(guarded(source), hosts));
  if (typeof expected === "number") {
    expect(outcome).toEqual({ ok: true, value: expected });
    return;
  }

  expect(!outcome.ok && outcome.error.message.includes(expected)).toBe(true);
});

test.each<[string, number]>([
  // A refined parameter takes an argument that satisfies its refinement, as a literal, a refined name, or a name that implies it.
  ["fn f(x : I32 != 0) : I32 => x; f(4I32)", 4],
  ["fn f(x : I32 != 0) : I32 => x; let y : I32 > 3 = 4I32; f(y)", 4],
  ["fn f(x : I32 != 0) : I32 => x; let y : I32 > 3 = 4I32; f(if (true) y else 5I32)", 4],
  // A plain name is passed when an if condition narrows it to the refinement.
  ["fn f(x : I32 != 0) : I32 => x; fn g(z : I32) : I32 => if (z != 0I32) f(z) else 0I32; g(3I32)", 3],
  // The body sees the refinement of its parameter.
  ["fn f(x : I32 != 0) : I32 => { let y : I32 != 0 = x; y }; f(1I32)", 1],
  // The refinement is checked for generic, method, and extern calls.
  ["fn g<T>(t : T, x : I32 != 0) : I32 => x; g(1I32, 2I32)", 2],
  ["struct S { v : I32 } fn m(&S.this, x : I32 != 0) : I32 => x; let s = S { v : 1I32 }; s.m(2I32)", 2],
  ["fn f(x : I32 != 0, y : I32) : I32 => plusI32(x, y); f(1I32, 2I32)", 3],
])("%s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(source)))).toEqual({ ok: true, value });
});

test.each<[string, string]>([
  ["fn f(x : I32 != 0) : I32 => x; f(0I32)", '0 is not allowed by I32 != 0 for argument 1 of "f"'],
  ["fn f(x : I32 != 0) : I32 => x; let y = 4I32; f(y)", "is not refined"],
  ["fn f(x : I32 != 0) : I32 => x; fn g(z : I32) : I32 => f(z); g(3I32)", "is not refined"],
  ["fn f(x : I32 != 0) : I32 => { let y : I32 > 5 = x; y }; f(1I32)", "is refined by a different refinement"],
  ["fn f(x : I32 != 0) : I32 => x; let g = f; 1I32", "has a refined parameter, so it cannot be used as a function value"],
  ["fn g<T>(t : T, x : I32 != 0) : I32 => x; g(1I32, 0I32)", '0 is not allowed by I32 != 0 for argument 2 of "g"'],
  ["struct S { v : I32 } fn m(&S.this, x : I32 != 0) : I32 => x; let s = S { v : 1I32 }; s.m(0I32)", '0 is not allowed by I32 != 0 for argument 2 of "m"'],
  ["extern fn h(x : I32 != 0) : I32; h(0I32)", '0 is not allowed by I32 != 0 for argument 1 of "h"'],
])("%s is refused: %p", (source, text) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.message.includes(text)).toBe(true);
});

test("a method with a refined parameter does not satisfy a contract whose parameter is plain", () => {
  const result = outcomeOf(interpretAndCompileTuff("contract C { fn m(x : I32) : I32; } fn P() => { out fn m(x : I32 != 0) : I32 => x; this } type P satisfies C; fn use<T : C>(c : &T) : I32 => c.m(0I32); 1"));
  expect(!result.ok && result.error.message.includes('the parameter "x" of "m"')).toBe(true);
  expect(!result.ok && result.error.message.includes('"C"')).toBe(true);
});

test("a method body sees the refinement of its parameter", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn P() => { out fn m(x : I32 != 0) : I32 => { let y : I32 != 0 = x; y } this } P().m(1I32)"))).toEqual({ ok: true, value: 1 });
  const result = outcomeOf(interpretAndCompileTuff("fn P() => { out fn m(x : I32 != 0) : I32 => { let y : I32 > 5 = x; y } this } P().m(1I32)"));
  expect(!result.ok && result.error.message.includes("is refined by a different refinement")).toBe(true);
});

test.each<string>([
  "fn f(x : U8 < 1000) => x; 1",
  "fn f(x : U8 > 300) : U8 => { let y : U8 == 0 = x; y } 1",
  "extern fn h(x : U8 < 1000) : U8; 1",
])("a parameter bound outside its type's range is refused: %s", (source) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  expect(!result.ok && result.error.message.includes("outside the range of U8")).toBe(true);
});

test("a run-time argument that breaks its parameter's refinement names the parameter", () => {
  const type: SizedType = { kind: TypeKind.Sized, suffix: "I32", refinement: { relation: Relation.NotEqual, value: 0n } };
  const result = outcomeOf(annotateArgument("fn f(x : I32 != 0) : I32 => x;", type, { kind: literalKind("I32"), value: 0n }, parameterHolder("x")));
  expect(!result.ok && result.error.message.includes('0 is not allowed by I32 != 0 for the parameter "x"')).toBe(true);
});

test.each<[string, number]>([
  // An if without an else whose then-branch returns or yields leaves the rest of the block with its else-branch's narrowing.
  ["fn f(y : I32) : I32 => { if (y == 0I32) { return 0I32; } let x : I32 != 0 = y; x } f(3I32)", 3],
  ["fn f(y : I32) : I32 => { if (y != 0I32) { return 1I32; } let x : I32 == 0 = y; x } f(0I32)", 0],
  ["fn f(y : I32) : I32 => { let v = { if (y == 0I32) { yield 0I32; } let x : I32 != 0 = y; x }; v } f(4I32)", 4],
])("%s gives %p after an early exit", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(source)))).toEqual({ ok: true, value });
});

test.each<[string, string]>([
  // The narrowing ends with the fn: an outer name is not narrowed by it, and a mut name is never narrowed.
  ["let y = 5I32; fn g(k : I32) : I32 => { if (y == 0I32) { return 0I32; } 1I32 } let z : I32 != 0 = y; 1I32", "is not refined"],
  ["fn f(y : I32) : I32 => { let mut m : I32 = y; if (m == 0I32) { return 0I32; } let x : I32 != 0 = m; x } f(2I32)", "is not refined"],
])("%s is refused: %p", (source, text) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.message.includes(text)).toBe(true);
});


test.each<[string, number]>([
  ["fn f(x : U8 < U8::MAX - 1) : U8 => x + 1; f(253)", 254],
  ["let x : U8 <= U8::MAX = 255; x", 255],
  ["let x : I32 > I32::MIN + 1 = 0; x", 0],
  ["let x : I32 > -I32::MAX - 1 = 0; x", 0],
  ["let x : U8 < 10 - 2 + 1 = 8; x", 8],
  ["struct S { x : U8 < U8::MAX - 1 } let s = S { x : 3 }; s.x", 3],
  ["let y = 3U8; if (y is U8 < U8::MAX - 1) { y + 1U8 } else { 0U8 }", 4],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, string]>([
  ["fn f(x : U8 < U8::MAX - 1) : U8 => x + 1; f(254)", "254"],
  ["let x : U8 < U8::MAX + 1 = 0; x", "outside the range of U8"],
  ["let x : U8 < I32::MAX = 0; x", "a bound of U8 is required"],
  ["let y = 1U8; let x : U8 < U8::MAX - y = 0; x", "a number or a bound such as U8::MAX is required"],
  ["let x : U8 < U8::MAX - 1U8 = 0; x", "without a suffix"],
])("interpretTuff(%p) is refused", (input, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(cause) } });
});

const BOUNDED = "fn f(x : U8 < U8::MAX - 1) : U8 => x + 1; let y = 3U8; ";

test.each<[string, number]>([
  [BOUNDED + "if (y < U8::MAX - 1U8) { f(y) } else { 0U8 }", 4],
  [BOUNDED + "if (U8::MAX - 1U8 > y) { f(y) } else { 0U8 }", 4],
  [BOUNDED + "if (y >= U8::MAX - 1U8) { 0U8 } else { f(y) }", 4],
  ["let x : U8 < U8::MAX + 1 - 2 = 3; x", 3],
  ["let x : U64 < U64::MAX - 1 = 5; 1", 1],
])("a constant in a bound or a condition: %p returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, string]>([
  [BOUNDED + "if (y < U8::MAX + 1U8 - 2U8) { f(y) } else { 0U8 }", "not proven to stay within U8::MAX"],
  ["let x : U8 < U8::MAX * 1 = 0; x", "+ and -"],
  ["fn f(x : U8 < U8::MAX + 1) : U8 => x; 1", "outside the range"],
  ["let x : I8 > -I8::MIN = 0; x", "outside the range"],
])("a constant out of reach: %p is refused", (input, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(cause) } });
});
