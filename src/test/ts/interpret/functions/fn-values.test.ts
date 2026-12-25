import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";

const ADD = "fn add(first : I32, second : I32) : I32 => plusI32(first, second);";

test.each<[string, number]>([
  [`${ADD} let func : &(I32, I32) => I32 = add; func(3, 4)`, 7],
  [`${ADD} let func = add; func(3, 4)`, 7],
  [`${ADD} let func : (I32, I32) => I32 = add; func(3, 4)`, 7],
  [`${ADD} let func : &mut (I32, I32) => I32 = add; func(3, 4)`, 7],
  [`${ADD} let func : &(I32, I32) => I32 = add; let other : &(I32, I32) => I32 = func; other(1, 2)`, 3],
  ["let f : &(I32) => I32 = (x : I32) => plusI32(x, 1); f(4)", 5],
  ["let y : I32 = 10; let f = (x : I32) => plusI32(x, y); f(5)", 15],
  ["let mut total : I32 = 0; let f = (x : I32) => { total = plusI32(total, x); total }; f(5); f(6); total", 11],
  ["let mut total : I32 = 0; let f : &mut (I32) => I32 = (x : I32) => { total = plusI32(total, x); total }; f(5)", 5],
  ["let mut total : I32 = 0; let f : &mut (I32) => I32 = (x : I32) => { total = plusI32(total, x); total }; f(5); total", 5],
  ["fn twice(x : I32) : I32 => timesI32(x, 2I32); let f : &(I32) => I32 = twice; f(4)", 8],
  ["fn hi() : Void => {}; fn run(f : () => Void) : Void => { f(); }; run(hi); 2", 2],
  ["fn hi() : Void => {}; let f : &() => Void = () => { hi(); }; f(); 1", 1],
  ["let mut total : I32 = 0; let f : &mut () => Void = () => { total = plusI32(total, 1I32); }; f(); f(); total", 2],
  ["let f : &() => I32 = () => 3; f()", 3],
  ["fn hi() : Void => {}; let f = () : Void => { hi(); }; f(); 1", 1],
  ["fn run(f : (I32) => Void) : Void => { f(1); }; run(x => {}); 2", 2],
  ["fn hi() : Void => {}; fn run(f : () => Void) : Void => { f(); }; run(() : Void => { hi(); }); 2", 2],
])("interpretTuff(%p) is ok with %p", (input, value) => {
  expect(interpretAndCompileTuff(guarded(input))).toEqual(ok(value));
});

test.each<[string, InterpretTuffReason]>([
  [`${ADD} let func : &(I32) => I32 = add; 1`, InterpretTuffReason.TypeMismatch],
  ["let mut total : I32 = 0; let f : &(I32) => I32 = (x : I32) => { total = plusI32(total, x); total }; 1", InterpretTuffReason.TypeMismatch],
  [`${ADD} let func : (I32, I32) => I32 = add; plusI32(func(3, 4), func(1, 2))`, InterpretTuffReason.UseAfterMove],
  [`${ADD} let func : (I32, I32) => I32 = add; let other = func; func(3, 4)`, InterpretTuffReason.UseAfterMove],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(interpretAndCompileTuff(guarded(input))).toMatchObject({ ok: false, error: { reason } });
});

test.each<[string, InterpretTuffReason]>([
  ["let mut x = 0; let r = &x; let f = () => { x = 5; x }; f(); *r", InterpretTuffReason.ReferenceMisuse],
  ["let mut x = 0; fn g() : I32 => { x = 5; x }; let r = &x; let h = g; h(); *r", InterpretTuffReason.ReferenceMisuse],
  ["struct P { x : I32 } let a = [P { x : 1 }, P { x : 2 }]; let b = a; let f = () => a[0].x; 1", InterpretTuffReason.UseAfterMove],
])("interpretTuff(%p) is rejected (reviewer-provided)", (input, reason) => {
  expect(interpretAndCompileTuff(guarded(input))).toMatchObject({ ok: false, error: { reason } });
});

test.each<string>([
  "let mut x = 0; fn g() : I32 => { x = 5; x }; let h : &() => I32 = g; h()",
  "let mut x = 0; fn g() : I32 => { x = 5; x }; let h : &() => I32 = () => g(); h()",
])("interpretTuff(%p) is a type mismatch, since the value writes a name outside it (reviewer-provided)", (input) => {
  expect(interpretAndCompileTuff(guarded(input))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
});

test("interpretTuff runs a closure in a generic fn with the type argument of the call (reviewer-provided)", () => {
  expect(interpretAndCompileTuff("fn g<T : Int>(x : T) : T => { let f = (y : T) => y; f(x) }; g<U8>(2)")).toEqual(ok(2));
});

test("interpretTuff rejects a closure body with an unknown name (reviewer-provided)", () => {
  expect(interpretAndCompileTuff("let f = () => zz; 1")).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.UnknownIdentifier } });
});

test("interpretTuff rejects a closure with a repeated parameter (reviewer-provided)", () => {
  expect(interpretAndCompileTuff("let f = (x : I32, x : I32) => x; 1")).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
});

test("interpretTuff says what a called name holds when it is not a function (reviewer-provided)", () => {
  expect(interpretAndCompileTuff("let f = 5; f()")).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch, cause: expect.stringContaining("a number") } });
});

const RUN = "fn hi() : Void => {}; fn run(f : () => Void) : Void => { f(); }; fn t(f : () => I32) : I32 => f(); ";

test.each<[string, number]>([
  [`${RUN}t(if (true) () => { 1 } else () => { 2 }); 9`, 9],
  [`${RUN}run(if (true) () : Void => { hi(); } else () : Void => { }); 1`, 1],
  [`${RUN}run(() => { run(() => { hi(); }); }); 1`, 1],
  [`${RUN}let a = [() => { hi(); }]; 1`, 1],
  [`${RUN}() => { hi(); }; 1`, 1],
])("interpretTuff(%p) takes a closure's braces as no block, giving %p (reviewer-provided)", (input, value) => {
  expect(interpretAndCompileTuff(guarded(input))).toEqual(ok(value));
});

test.each<string>([`${RUN}t(() => { 1 } + 1); 1`, "{ 1 } * 2; 3"])("interpretTuff(%p) still refuses a block in a statement (reviewer-provided)", (input) => {
  expect(interpretAndCompileTuff(guarded(input))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
});

test.each<[string, string]>([
  ["fn hi() : Void => {}; let f = () : Void => 3; f(); 1", "its result type is Void"],
  ["fn hi() : Void => {}; let f : &() => U8 = () => { hi(); }; 1", "=> Void"],
])("interpretTuff(%p) spells the type as %p (reviewer-provided)", (input, spelled) => {
  const result = interpretAndCompileTuff(input);
  expect(result.ok ? "" : result.error.message).toContain(spelled);
});
