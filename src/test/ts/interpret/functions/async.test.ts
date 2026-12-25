import { expect, test } from "bun:test";
import { interpretAndCompileTuff, interpretAndCompileTuffModules } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

const FNS = "async fn one() : U8 => 1U8; async fn two() : U8 => { 2U8 } async fn hi() : Void => {} ";

test.each<[string, number]>([
  ["let mut r : U8 = 0U8; one()(x => { r = x; }); r", 1],
  ["async fn f() : U8 => { let a = one().await; let b : U8 = two().await; if (a <= U8::MAX - b) { a + b } else { 0U8 } } let mut r : U8 = 0U8; f()(x => { r = x; }); r", 3],
  ["async fn f() : Void => { hi().await; hi().await; } let mut n = 0; f()(() => { n = 7; }); n", 7],
  ["async fn id<T>(v : T) : T => v; async fn f() : U8 => { let a = id(4U8).await; a } let mut r : U8 = 0U8; f()(x => { r = x; }); r", 4],
  ["fn cps() : ((U8) => Void) => Void => (k : (U8) => Void) => { k(5U8); }; async fn f() : U8 => { let a = cps().await; a } let mut r : U8 = 0U8; f()(x => { r = x; }); r", 5],
])("interpretTuff(%p) is ok with %p", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(`${FNS}${input}`))).toEqual({ ok: true, value: value });
});

test.each<[string, string]>([
  ["let x = one().await; x", "not a statement of an async fn's body"],
  ["async fn f() : U8 => { 1U8 + one().await } 1", "not a statement of an async fn's body"],
  ["async fn f() : U8 => { if (true) { hi().await; } 1U8 } 1", "not a statement of an async fn's body"],
  ["async fn f() : U8 => { let a = one().await; a; } 1", "has no final expression"],
  ["async fn f() : Void => 1U8; 1", "its result is Void"],
  ["async fn f() => 1U8; 1", "has no written result type"],
  ["async fn f() : U8 1U8; 1", 'where "=>" is required'],
  ["async fn f() : U8 => 1U8 1", 'where ";" is required'],
  ["async fn f() : U8 => { let mut a = one().await; a } 1", "where a name is required"],
  ["async fn f() : U8 => { let a = 1U8.await; a } 1", "neither a call nor a name"],
  ["async fn f() : U8 => { let a = one().await a } 1", "after an await"],
])("interpretTuff(%p) is malformed: %p", (input, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(`${FNS}${input}`))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, cause: expect.stringContaining(cause) } });
});

function messageOf(input: string): string {
  const result = outcomeOf(interpretAndCompileTuff(`${FNS}${input}`));
  return result.ok ? "" : result.error.message;
}

test.each<string>([
  "async fn f() : U8 => { let x = 1U8; return x; x } 1",
  "async fn f() : U8 => { hi().await; return 1U8; 1U8 } 1",
  "async fn f() : U8 => { if (true) { return 1U8; } 1U8 } 1",
  "async fn f() : Void => { return 1U8; } 1",
  "async fn f() : Void => { hi().await; return 1U8; } 1",
  "async fn f() : Void => { if (true) { return 1U8; } } 1",
])("interpretTuff(%p) refuses return in an async body (reviewer-provided)", (input) => {
  expect(messageOf(input)).toContain("async fn");
});

test("a return in a plain fn inside an async fn is valid (reviewer-provided)", () => {
  expect(messageOf("async fn f() : U8 => { fn g() : U8 => { return 1U8; 0U8 } g() } 1")).toBe("");
});

test.each<[string, string]>([
  ["async fn f() : U8 => { let a : U8 != 0 = one().await; a } 1", "given a refinement"],
  ["async fn f() : U8 => { let [a, b] = one().await; a } 1", "bound by a pattern"],
  ["async fn f() : U8 => { hi().await; 1U8 } + 1U8; 1", '"await"'],
  ["async fn f() : Bool => 1U8; 1", "async fn f"],
  ["out async fn f() : U8 => 1U8; 1", "async"],
  ["async out fn f() : U8 => 1U8; 1", "async"],
])("interpretTuff(%p) is refused with %p (reviewer-provided)", (input, cause) => {
  expect(messageOf(input)).toContain(cause);
});

test("the continuation is named without a token number (reviewer-provided)", () => {
  expect(messageOf("async fn f() : Bool => 1U8; 1")).not.toMatch(/async return \d/);
});

test.each<[string, number]>([
  ["async fn f() : U8 => { async fn g() : U8 => { let a = one().await; a } let b = g().await; b } let mut r : U8 = 0U8; f()(x => { r = x; }); r", 1],
  ["async fn f() : U8 => { let mut t = 0U8; hi().await; t = 9U8; t } let mut r : U8 = 0U8; f()(x => { r = x; }); r", 9],
  ["async fn f() : U8 => { let a = [4U8, 5U8]; hi().await; a[1] } let mut r : U8 = 0U8; f()(x => { r = x; }); r", 5],
])("interpretTuff(%p) is ok with %p (reviewer-provided)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(`${FNS}${input}`))).toEqual({ ok: true, value: value });
});

test.each<string>([
  "async fn f() : U8 => { one().await; 1U8 } 1",
  "async fn f() : Void => { let a = hi().await; } 1",
])("interpretTuff(%p) is a type mismatch (reviewer-provided)", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(`${FNS}${input}`))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
});

test("a module of a module set calls its own async fn (reviewer-provided)", () => {
  const modules = { Main: "async fn one() : U8 => 1U8; async fn two() : U8 => { let a = one().await; a } let mut r : U8 = 0U8; two()(x => { r = x; }); r" };
  expect(outcomeOf(interpretAndCompileTuffModules("Main", modules, {}))).toEqual({ ok: true, value: 1 });
});


test("a plain fn between two async fns calls the inner one and returns its result, so async does not spread", () => {
  const program = `
    async fn inner() : U8 => 5U8;

    fn middle() : U8 => {
      let mut received = 0U8;
      inner()(value => { received = value; });
      received
    }

    async fn outer() : U8 => {
      let a = middle();
      a
    }

    let mut result = 0U8;
    outer()(value => { result = value; });
    result
  `;

  expect(outcomeOf(interpretAndCompileTuff(program))).toEqual({ ok: true, value: 5 });
});

test("a plain fn sees the result of an async fn that itself awaits (reviewer-provided)", () => {
  const program = `
    async fn base() : U8 => 5U8;

    async fn inner() : U8 => {
      let v = base().await;
      v
    }

    fn middle() : U8 => {
      let mut received = 0U8;
      inner()(value => { received = value; });
      received
    }

    async fn outer() : U8 => {
      let a = middle();
      a
    }

    let mut result = 0U8;
    outer()(value => { result = value; });
    result
  `;

  expect(outcomeOf(interpretAndCompileTuff(program))).toEqual({ ok: true, value: 5 });
});

test("a plain fn sees only what the callback wrote before the callee returned (reviewer-provided)", () => {
  const program = `
    fn never(k : (U8) => Void) : Void => {};

    fn middle() : U8 => {
      let mut received = 0U8;
      never(v => { received = v; });
      received
    }

    middle()
  `;

  expect(outcomeOf(interpretAndCompileTuff(program))).toEqual({ ok: true, value: 0 });
});

test.each<[string, string]>([
  ["async fn f() : U8 => { let a = await one(); a } 1", "written before the call"],
  ["struct P { await : U8 } 1", 'the field "await"'],
])("interpretTuff(%p) is refused with %p", (input, cause) => {
  expect(messageOf(input)).toContain(cause);
});

test.each<[string, number]>([
  ["async fn f() : U8 => { (hi()).await; 1U8 } let mut r : U8 = 0U8; f()(x => { r = x; }); r", 1],
  ["let await = 1U8; await", 1],
])("interpretTuff(%#) reads .await as a suffix (reviewer-provided)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(`${FNS}${input}`))).toEqual({ ok: true, value: value });
});

test.each<[string, string]>([
  ["async fn f() : U8 => { let mut x = 0U8; x = one().await; x } 1", "let y = f().await; x = y;"],
  ["async fn f() : U8 => { let a = 1U8 + one().await; a } 1", "not a statement of an async fn's body"],
  ["fn g(v : U8) : U8 => v; async fn f() : U8 => { let a = g(one().await); a } 1", "not a statement of an async fn's body"],
  ["async fn f() : U8 => { let a = one().await.x; a } 1", "not a statement of an async fn's body"],
  ["fn S(await : U8) => { this } 1", 'the member "await"'],
  ["fn S(x : U8) => { fn await() : U8 => 1U8; this } 1", 'the member "await"'],
  ["fn S(x : U8) => { let await = 1U8; this } 1", 'the member "await"'],
  ["out fn await() : U8 => 1U8; 1", 'the member "await"'],
  ["contract C { fn await(&this) : U8; } 1", 'the member "await"'],
])("interpretTuff(%#) is refused with %p (reviewer-provided)", (input, part) => {
  expect(messageOf(input)).toContain(part);
});

test("a method call on a temporary can be awaited (reviewer-provided)", () => {
  const program = `
    struct S { x : U8 }
    fn make() : S => S { x : 7U8 };
    fn get(&S.this) : ((U8) => Void) => Void => { let x = S.this.x; (k : (U8) => Void) => { k(x); } };
    async fn f() : U8 => {
      let a = make().get().await;
      a
    }
    let mut r = 0U8;
    f()(v => { r = v; });
    r
  `;

  expect(outcomeOf(interpretAndCompileTuff(program))).toEqual({ ok: true, value: 7 });
});

const FUTURE = "type Future<T> = (T => Void) => Void; ";
const RUN = "let mut r = 0I32; ";

// An async fn returns a future: a closure that owns what it uses and is given the continuation.
test.each<[string, number]>([
  [`async fn add(v : I32) : I32 => v; ${RUN}add(50I32)(x => { r = x; }); r`, 50],
  [`fn add(v : I32) : ((I32 => Void) => Void) => { return (k : I32 => Void) => { k(v); }; } ${RUN}add(50I32)(x => { r = x; }); r`, 50],
  [`${FUTURE}fn add(v : I32) : Future<I32> => (k : I32 => Void) => { k(v); }; async fn f() : I32 => { let a = add(7I32).await; a } ${RUN}f()(x => { r = x; }); r`, 7],
  [`${FUTURE}async fn a() : I32 => 3I32; async fn b() : Future<I32> => a(); async fn c() : I32 => { let f = b().await; let x = f.await; x } ${RUN}c()(x => { r = x; }); r`, 3],
  [`async fn one() : I32 => 1I32; fn take(f : (I32 => Void) => Void) : Void => { f(x => {}); }; take(one()); 1I32`, 1],
  [`fn mk(x : I32) : () => I32 => () => x; let g = mk(5I32); g()`, 5],
  [`fn mk() : () => I32 => { let x = 5I32; () => x } mk()()`, 5],
  [`fn mk(x : [I32; 2]) : () => I32 => () => x[0]; let g = mk([4I32, 2I32]); g()`, 4],
  [`fn mk(x : &I32) : () => I32 => () => *x; let y = 2I32; mk(&y)()`, 2],
  [`struct S { x : I32 } async fn f(s : S) : I32 => s.x; ${RUN}f(S { x : 3I32 })(v => { r = v; }); r`, 3],
  [`extern type H; extern fn make() : H; extern fn read(h : H) : I32; async fn f(h : H) : I32 => read(h); ${RUN}f(make())(v => { r = v; }); r`, 9],
  [`fn f() : I32 => { return 1I32; } f()`, 1],
])("interpretTuff(%#) gives %p", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(input, { make: () => ({}), read: () => 9 }))).toEqual({ ok: true, value: value });
});

const DROP = "struct W { x : I32 } fn drop(W.this) : Void => {}; ";

test.each<[string, string]>([
  [`${DROP}async fn f(w : W) : I32 => w.x; 1`, "a returned closure uses w, whose value has a drop"],
  [`${DROP}async fn id<T>(v : T) : T => v; id(W { x : 1I32 })(w => {}); 1`, "gives the type parameter T a type with a drop"],
  [`${DROP}fn mk<T>(v : T) : () => T => () => v; let f = mk(W { x : 1I32 }); 1`, "gives the type parameter T a type with a drop"],
  [`fn mk() : () => I32 => { let x = 5I32; let r = &x; () => *r } mk()()`, "goes out of scope first"],
  [`async fn one() : I32 => 1I32; let p = one(); p(x => {}); p(x => {}); 1`, "p was moved"],
])("interpretTuff(%#) is refused with %p", (input, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok ? "" : result.error.message).toContain(cause);
});
