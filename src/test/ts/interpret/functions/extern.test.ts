import { expect, test } from "bun:test";
import { interpretAndCompileTuff, interpretAndCompileTuffModules } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import type { HostFns } from "../../../../main/ts/core/semantics/state/scope.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, HostFns, number]>([
  ["extern fn get() : I32;\nget()", { get: () => 100 }, 100],
  ["extern fn add(a : I32, b : I32) : I32;\nadd(2I32, 3I32)", { add: (a, b) => Number(a) + Number(b) }, 5],
  ["extern fn get() : I32;\nplusI32(get(), get())", { get: () => 7 }, 14],
  ["extern fn ok() : Bool;\nif (ok()) 1 else 0", { ok: () => true }, 1],
  ["extern fn log() : Void;\nlog();\n1", { log: () => undefined }, 1],
  ["extern fn arr() : [I32; 3];\narr()[1]", { arr: () => [1, 2, 3] }, 2],
  ["struct P { x : I32, y : I32 } extern fn mk() : P;\nmk().y", { mk: () => ({ x: 1, y: 9 }) }, 9],
  ["extern fn sum(a : [I32; 2]) : I32;\nlet a = [4I32, 5I32]; sum(a)", { sum: (xs) => (Array.isArray(xs) ? Number(xs[0]) + Number(xs[1]) : 0) }, 9],
])("interpretTuff(%p) with host functions returns %p", (input, hosts, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input), hosts))).toEqual({ ok: true, value: expected });
});

test.each<[string, HostFns, InterpretTuffReason, string]>([
  ["extern fn get() : I32;\nget()", {}, InterpretTuffReason.HostFailure, "no host function is registered for the extern fn \"get\""],
])("interpretTuff(%p) with bad host %p fails with %p", (input, hosts, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input), hosts));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, InterpretTuffReason, string]>([
  ["extern fn get(x : &I32) : I32;\n1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["extern fn get() : I32\n1", InterpretTuffReason.MalformedExpression, "where \";\" is required after an extern fn"],
  ["extern get() : I32;\n1", InterpretTuffReason.MalformedExpression, "found \"get\" at line 1, column 8"],
  ["struct P { x : &I32 } extern fn mk() : P; 1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["struct P { x : () => I32 } extern fn f(p : [P; 1]) : I32; 1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["fn P(x : I32) => { this } extern fn mk() : P; 1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["fn P<T>(x : T) => { this } extern fn mk() : P<I32>; 1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["extern fn get(out x : I32) : I32; 1", InterpretTuffReason.MalformedExpression, "\"out\" is written before a parameter"],
  ["module N { extern fn get() : I32; } 1", InterpretTuffReason.MalformedExpression, "is written in a module"],
  ["module N { out let a = 1; } extern fn N() : I32; 1", InterpretTuffReason.MalformedExpression, "is named as a module"],
])("interpretTuff(%p) fails to parse with %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input), {}));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

const GET = "extern fn get() : I32;\nget()";
const PAIR = "struct P { x : I32 } extern fn mk() : P;\nmk().x";

test.each<[string, HostFns, number]>([
  ["extern fn dbl(I32.this) : I32;\n2I32.dbl()", { dbl: (x) => Number(x) * 2 }, 4],
  [PAIR, { mk: () => ({ x: 1, y: 2 }) }, 1],
  [PAIR, { mk: (): unknown => Object.create({ get x(): number { return 3; } }) }, 3],
])("interpretTuff(%p) accepts the host result of %p as %p", (input, hosts, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input), hosts))).toEqual({ ok: true, value: expected });
});

test.each<[string, HostFns, InterpretTuffReason, string]>([
  ["extern fn toString() : I32;\ntoString()", {}, InterpretTuffReason.HostFailure, "no host function is registered"],
])("interpretTuff(%p) with host %p fails with %p", (input, hosts, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input), hosts));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("a host that reuses one object is replayed as it was at each call", () => {
  const box = { n: 0 };
  const source = "struct P { n : I32 } extern fn next() : P; let a = next(); let b = next(); if (a.n == 1I32 && b.n == 2I32) 1 else 0";
  const next = (): unknown => {
    box.n += 1;
    return box;
  };

  expect(outcomeOf(interpretAndCompileTuff(source, { next }))).toEqual({ ok: true, value: 1 });
});

test.each<[string, HostFns]>([
  ["struct Q { m : Bool } struct P { q : Q } extern fn get() : P; let a = get(); if (a.q.m) 1 else 2", { get: () => ({}) }],
  ["struct P { m : I32 } extern fn get() : P; get().m", { get: () => ({}) }],
])("%s with a host that breaks its signature does not throw", (source, hosts) => {
  expect(outcomeOf(interpretAndCompileTuff(source, hosts))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.InternalError } });
});

test("what a host throws reaches the caller", () => {
  const boom = (): unknown => {
    throw new Error("boom");
  };

  expect(() => interpretAndCompileTuff("extern fn get() : I32; get()", { get: boom })).toThrow("boom");
});

test.each<[string, HostFns, number]>([
  ['extern fn count(s : &Str) : I32;\ncount("hi")', { count: (s) => (s === "hi" ? 2 : 0) }, 2],
  ['extern fn same(s : &Str) : I32;\nsame("\u00e9\u4e2d")', { same: (s) => (s === "\u00e9\u4e2d" ? 1 : 0) }, 1],
  ['extern fn same(s : &Str) : I32;\nlet t = "ab"; same(t)', { same: (s) => (s === "ab" ? 1 : 0) }, 1],
])("interpretTuff(%p) gives a &Str parameter to the host as a JS string", (input, hosts, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input), hosts))).toEqual({ ok: true, value: expected });
});

test.each<[string]>([
  ["extern fn text() : &Str;\n1"],
  ["extern fn text(s : Str[2]) : I32;\n1"],
  ["extern fn text(s : &mut Str) : I32;\n1"],
])("interpretTuff(%p) is refused: a host cannot return text, or take it by value", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
});

test.each<[string, string[], string]>([
  ['extern fn f(s : &Str) : I32;\nf("\ufeffa")', [], "\ufeffa"],
  ['extern fn f(s : &Str) : I32;\nlet a = "\u00e9"; f(&a[0..1])', [], "\ufffd"],
  ["extern fn f(s : &Str) : I32;\nif (args.length > 0USize) f(args[0]) else 0", ["x\u00e9"], "x\u00e9"],
  ['extern fn f(s : &Str) : I32;\nlet g = f; g("v")', [], "v"],
])("interpretTuff(%p) with arguments %p gives the host %p", (input, args, expected) => {
  const seen: unknown[] = [];
  const f = (s: unknown): number => {
    seen.push(s);
    return 1;
  };

  expect(outcomeOf(interpretAndCompileTuff(guarded(input), { f }, args))).toEqual({ ok: true, value: 1 });
  expect(seen).toEqual([expected]);
});

test("a module passes a &Str to an imported native function", () => {
  const main = 'module M { let { extern f } = extern lib; extern fn f(s : &Str) : I32; out fn g() => f("in"); } M.g()';
  const lib = "export function f(s: string) { return s.length; }";

  expect(outcomeOf(interpretAndCompileTuffModules("Main", { Main: main }, { lib }))).toEqual({ ok: true, value: 2 });
});

test.each<[string, HostFns, number]>([
  ["extern fn name() : &global Str;\nextern fn count(s : &Str) : I32;\ncount(name())", { name: () => "\u00e9\u4e2d", count: (s) => (s === "\u00e9\u4e2d" ? 1 : 0) }, 1],
  ["extern fn name() : &global Str;\nextern fn count(s : &Str) : I32;\nlet t = name(); count(t)", { name: () => "\u00e9\u4e2d", count: (s) => (s === "\u00e9\u4e2d" ? 1 : 0) }, 1],
])("interpretTuff(%p) gives back the text a host returns, exactly", (input, hosts, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input), hosts))).toEqual({ ok: true, value: expected });
});

test.each<[string]>([
  ["extern fn text() : &Str;\n1"],
  ["fn text() : &global Str => \"a\";\n1"],
])("interpretTuff(%p) is refused: text is returned only by an extern fn as &global Str", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
});

test.each<[string]>([
  ["let x : &global Str = \"a\"; 1"],
  ["extern fn f(s : &global Str) : I32;\n1"],
  ["extern fn f() : &mut global Str;\n1"],
  ["extern fn f() : &global Str[2];\n1"],
  ["extern fn f() : &global [I32; 1];\n1"],
])("interpretTuff(%p) says where global may be written", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, cause: expect.stringContaining("global is written only in the return type of an extern fn") } });
});

test.each<[string, HostFns, number]>([
  ["extern fn name() : &global Str;\nlet t = name(); if (t.length == 5USize) 1 else 0", { name: () => "\u00e9\u4e2d" }, 1],
  ['extern fn echo(s : &Str) : &global Str;\nextern fn count(s : &Str) : I32;\nlet t = { let a = "x"; echo(a) }; count(t)', { echo: (s) => `${String(s)}${String(s)}`, count: (s) => String(s).length }, 2],
  ["extern fn name() : &global Str;\nextern fn count(s : &Str) : I32;\nfn f() : &Str => name(); count(f())", { name: () => "\ud800", count: (s) => (s === "\ufffd" ? 1 : 0) }, 1],
])("interpretTuff(%p) holds a global result as its UTF-8 bytes", (input, hosts, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input), hosts))).toEqual({ ok: true, value: expected });
});

test("an imported native function returns global text", () => {
  const main = "let { extern greet } = extern lib; extern fn greet() : &global Str; let t = greet(); if (t.length == 3USize) 1 else 0";
  const lib = 'export function greet() { return "hey"; }';

  expect(outcomeOf(interpretAndCompileTuffModules("Main", { Main: main }, { lib }))).toEqual({ ok: true, value: 1 });
});

test.each<[string, string]>([
  ["extern fn get(x : &I32) : I32;\n1", 'the parameter "x" of the extern fn "get" has the type &I32'],
  ["struct P { x : &I32 } extern fn mk() : P; 1", 'the extern fn "mk" returns P, whose field "x" is &I32'],
  ["struct Q { y : &I32 } struct P { x : Q } extern fn f(p : P) : I32; 1", 'the parameter "p" of the extern fn "f" has the type P, whose field "x" is Q, whose field "y" is &I32'],
  ["extern fn g() : [&Str; 1];\n1", 'the extern fn "g" returns [&Str; 1]'],
])("interpretTuff(%p) names the type a host cannot pass: %p", (input, named) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  if (!result.ok) expect(result.error.cause).toContain(named);
});

test.each<[string, string]>([
  ["struct P { x : &I32 } extern fn f() : [P; 2]; 1", 'returns [P; 2], whose elements are P, whose field "x" is &I32'],
  ["extern fn g() : [&Str; 1];\n1", "whose elements are &Str"],
  ["fn P(x : I32) => { this } extern fn mk() : P; 1", "returns P, the struct of a fn"],
])("interpretTuff(%p) names the refused part of the type: %p", (input, named) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  if (!result.ok) expect(result.error.cause).toContain(named);
});

test("a refusal cuts a long name", () => {
  const long = "a".repeat(3000);
  const result = outcomeOf(interpretAndCompileTuff(`struct ${long} { x : &I32 } extern fn mk() : ${long}; 1`));

  expect(result).toMatchObject({ ok: false });
  if (!result.ok) expect(result.error.cause.length).toBeLessThan(200);
});

test("a refusal of a type gives the line and column of the declaration", () => {
  const result = outcomeOf(interpretAndCompileTuff("let a = 1;\nextern fn get(x : &I32) : I32;\na"));

  expect(result).toMatchObject({ ok: false, error: { cause: expect.stringContaining("in the declaration at line 2, column 11") } });
});

test.each<[string, string[], string[]]>([
  ["extern fn f(a : &[&Str]) : I32;\nf(args)", ["a", "\u00e9"], ["a", "\u00e9"]],
  ["extern fn f(a : &[&Str]) : I32;\nf(args)", [], []],
  ["extern fn f(a : &[&Str]) : I32;\nf(args)", ["\ufeffb"], ["\ufeffb"]],
])("interpretTuff(%p) with arguments %p gives the host the JS array %p", (input, args, expected) => {
  const seen: unknown[] = [];
  const f = (a: unknown): number => {
    seen.push(a);
    return 1;
  };

  expect(outcomeOf(interpretAndCompileTuff(guarded(input), { f }, args))).toEqual({ ok: true, value: 1 });
  expect(seen).toEqual([expected]);
});

test.each<[string]>([
  ["extern fn f(a : &mut [&Str]) : I32;\n1"],
  ["extern fn f() : &[&Str];\n1"],
])("interpretTuff(%p) is refused: a host cannot write a slice of text, or return one", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
});

/** Hosts that take and give functions. */
function fnHosts(): HostFns {
  let kept: unknown;
  const call = (fn: unknown, ...args: readonly unknown[]): unknown => (typeof fn === "function" ? Reflect.apply(fn, undefined, args) : undefined);
  return {
    run: (f) => call(f, 2),
    twice: (f) => (x: unknown) => call(f, call(f, x)),
    later: (x) => (k: unknown) => {
      call(k, x);
    },
    compose: (g) => call(g, (y: unknown) => Number(y) * 10),
    store: (f) => {
      kept = f;
    },
    fire: () => call(kept, 5),
  };
}

test.each<[string, number]>([
  ["extern fn run(f : (I32) => I32) : I32; run((x) => x)", 2],
  ["extern fn run(f : &(I32) => I32) : I32; let k = 5; run((x : I32) => k)", 5],
  ["extern fn run(f : &mut (I32) => I32) : I32; let mut s = 0; let a = run((x : I32) => { s = x; x }); if (a == s) a else 0I32", 2],
  ["extern fn run(f : (I32) => I32) : I32; fn id(x : I32) => x; run(id)", 2],
  ["extern fn twice(f : (I32) => I32) : (I32) => I32; let g = twice((x : I32) => if (x >= 0I32 && x < 100I32) x * 3I32 else 0I32); g(2)", 18],
  ["type Future<T> = (T => Void) => Void; extern fn later(x : I32) : Future<I32>; let mut r = 0; later(7)((v) => { r = v; }); r", 7],
  ["extern fn compose(g : ((I32) => I32) => I32) : I32; compose((h) => h(4))", 40],
  ["extern fn store(f : (I32) => I32) : Void; extern fn fire() : I32; store((x) => x); fire()", 5],
  ["extern fn run(f : (I32) => I32) : I32; extern fn twice(f : (I32) => I32) : (I32) => I32; run((x : I32) => twice((y : I32) => y)(x))", 2],
])("interpretTuff(%p) passes functions to and from a host, giving %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input), fnHosts()))).toEqual({ ok: true, value: expected });
});

test("an error in a function that a host calls is the error of the program", () => {
  const source = "extern fn run(f : (I32) => I32) : I32; extern fn nope() : I32; run((x) => nope())";

  expect(outcomeOf(interpretAndCompileTuff(source, fnHosts()))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.HostFailure } });
});

test.each<[string, string]>([
  ["extern fn run(f : (&I32) => I32) : I32; 1", "whose parameter is &I32"],
  ["extern fn get() : () => &I32; 1", "whose result is &I32"],
  ["struct P { f : () => I32 } extern fn get() : P; 1", 'whose field "f" is () => I32'],
])("interpretTuff(%p) names the part of a function type a host cannot pass: %p", (input, named) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  if (!result.ok) expect(result.error.cause).toContain(named);
});

const handleHosts: HostFns = {
  give: (f) => (typeof f === "function" ? f({ id: 7 }) : 0),
  use: (h) => Reflect.get(Object(h), "id"),
};

test.each([
  "extern type H; extern fn give(f : (H) => I32) : I32; extern fn use(h : H) : I32; give((h) => use(h))",
  "extern type H; extern fn give(f : (H) => H) : H; extern fn use(h : H) : I32; use(give((h) => h))",
])("interpretTuff(%p) keeps a handle that a callback is given", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input, handleHosts))).toEqual({ ok: true, value: 7 });
});

const swallowing: HostFns = {
  swallow: (f) => { try { if (typeof f === "function") f(1); } catch { return 9; } return 0; },
  boom: () => { throw new Error("boom"); },
};

test("a host that catches what its callback throws gives one result in both backends", () => {
  const source = "extern fn swallow(f : (I32) => I32) : I32; extern fn boom() : I32; swallow((x) => boom())";
  expect(outcomeOf(interpretAndCompileTuff(source, swallowing))).toEqual({ ok: true, value: 9 });
});

test("a missing host that a callback needs stays a host failure", () => {
  const source = "extern fn swallow(f : (I32) => I32) : I32; extern fn absent() : I32; swallow((x) => absent())";
  expect(outcomeOf(interpretAndCompileTuff(source, swallowing))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.HostFailure } });
});

test("a function that fails after the run throws its diagnostic", () => {
  let kept: unknown;
  const hosts: HostFns = { store: (f) => { kept = f; } };
  const source = "extern fn store(f : () => I32) : Void; extern fn absent() : I32; store(() => absent()); 1";
  expect(outcomeOf(interpretAndCompileTuff(source, hosts))).toEqual({ ok: true, value: 1 });
  expect(() => { if (typeof kept === "function") kept(); }).toThrow(expect.objectContaining({ reason: InterpretTuffReason.HostFailure }));
});
