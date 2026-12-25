import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["fn Point(x : I32, y : I32) => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out fn manhattan() => plusI32(x, y); this } let rawFunction : (&Point.this) => I32 = Point::manhattan; let pt = Point(3, 4); rawFunction(&pt)", 7],
  ["fn Point(x : I32, y : I32) => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out fn manhattan() => plusI32(x, y); this } let pt = Point(3, 4); pt.manhattan()", 7],
  ["fn Point(x : I32) => { out let x2 = x; out fn get() => x2; this } let pt = Point(3); let f : (&Point.this) => I32 = Point::get; plusI32(f(&pt), pt.get())", 6],
  // A method value runs the one method on the receiver, so it copies no field and drops nothing.
  ["struct W { f : I32 } let mut n = 0I32; fn drop(W.this) : Void => { n = plusI32(n, 1I32); }; fn P() => { out let w = W { f : 1I32 }; out fn g() => 1I32; this } let p = P(); p.g(); p.g(); n", 0],
  ["struct W { f : I32 } let mut n = 0I32; fn drop(W.this) : Void => { n = plusI32(n, 1I32); }; fn P() => { out let w = W { f : 1I32 }; out fn g() => 1I32; this } let p = P(); let f : &(&P.this) => I32 = P::g; f(&p); f(&p); n", 0],
  // A parameter that an out fn reads through a reference is captured as a field.
  ["fn P(x : I32) => { out fn g() => { let r = &x; *r }; this } let p = P(3); p.g()", 3],
  // A method called by its path with its receiver first.
  ["fn P(x : I32) => { out let x2 = x; out fn g() => x2; this } let p = P(3); P::g(&p)", 3],
  // A method value inside a namespace, read by its path.
  ["namespace N { fn P(x : I32) => { out fn g() => x; this } out fn h() => { let p = P(3I32); let f = P::g; f(&p) + 0I32 }; } N::h()", 3],
])("interpretTuff(%p) returns %p (a method as a function value)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: value });
});

test.each<[string, InterpretTuffReason]>([
  ["fn Point(x : I32) => { out let x2 = x; out fn get() => x2; this } let pt = Point(3); let f : (&Point.this, I32) => I32 = Point::get; 1", InterpretTuffReason.TypeMismatch],
  ["fn Point(x : I32) => { out let x2 = x; out fn get() => x2; this } let f : (&Point.this) => I32 = Point::nope; 1", InterpretTuffReason.MalformedExpression],
  // A method that changes its struct has no path to read as a value.
  ["fn P(x : I32) => { out let mut n = x; out fn inc() : Void => { n += 1; }; this } let f : (&P.this) => I32 = P::inc; 1", InterpretTuffReason.MalformedExpression],
  // An out fn reads the array as a field, so the array cannot be moved out of its name.
])("interpretTuff(%p) is rejected with %p (a method as a function value)", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason } });
});

test("a method that changes its struct says so in its path error", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn P(x : I32) => { out let mut n = x; out fn inc() : Void => { n += 1; }; this } let f : (&P.this) => I32 = P::inc; 1"));
  expect(result).toMatchObject({ ok: false, error: { cause: expect.stringContaining("changes") } });
});

test("a moved name that an out fn reads says that it is a field", () => {
  const result = outcomeOf(interpretAndCompileTuff("struct Q { x : I32 } fn P(a : [Q; 2]) => { out fn g() => a[0].x; let b = a; this } 1"));
  expect(result).toMatchObject({ ok: false, error: { cause: expect.stringContaining("field") } });
});

test.each<[string, number]>([
  // A struct-fn nested in another fn, whose method values are checked once its struct is known.
  ["fn A() => { fn B() => { out fn g() => 1I32; this } this } 1", 1],
  ["fn A() => { fn B() => { out fn g() => 2I32; this }; let b = B(); let f = B::g; out let v = f(&b) + 0I32; this } A().v", 2],
])("interpretTuff(%p) returns %p (a method value of a nested struct fn)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: value });
});

test("a nested struct fn keeps a method that has the name of an outer one", () => {
  const source = "fn A() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let x = 1I32; out fn g(&this) => A.this.x; fn B() => { out let x = 2I32; out fn g(&this) => B.this.x; this }; let b = B(); out let y = plusI32(b.g(), 0I32); this }; let a = A(); plusI32(a.y, a.g())";
  expect(outcomeOf(interpretAndCompileTuff(guarded(source)))).toEqual({ ok: true, value: 3 });
});
