import { expect, test } from "bun:test";
import { interpretAndCompileTuffModules, interpretTuff } from "../../../index.ts";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../guards.ts";
import { outcomeOf } from "../outcome.ts";

test('interpretAndCompileTuffModules("lib::Main", ...) returns the value of the entry module', () => {
  expect(outcomeOf(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "let x = 100; x" }))).toEqual({ ok: true, value: 100 });
});

test("an entry that names no source module is a diagnostic", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("constructor", { "lib::Main": "1" }))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownModule, cause: 'no source module is named "constructor"' },
  });
});

test("a source module that is not the entry is not read", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "1", "lib::Other": "let" }))).toEqual({ ok: true, value: 1 });
});

test("an entry module fails as its source does on its own", () => {
  const alone = outcomeOf(interpretTuff("missing"));
  expect(alone.ok).toBe(false);
  expect(outcomeOf(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "missing" }))).toEqual(alone);
});

test('interpretAndCompileTuffModules("src::Main", ...) reads a member of a module it reaches', () => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.x", "src::Lib": "out let x = 100;" }))).toEqual({ ok: true, value: 100 });
});

test("modules that reach each other form a cycle, which is a diagnostic", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "lib::A.x", "lib::A": "out let x = lib::B.y;", "lib::B": "out let y = lib::A.x;" }))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ModuleCycle },
  });
});

test("folders that reach each other cannot be ordered, which is a layout diagnostic", () => {
  expect(
    outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::A.a", "src::A": "out let a = other::C.c;", "other::C": "out let c = src::B.b;", "src::B": "out let b = 1;" })),
  ).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ModuleLayout } });
});

test("a long chain of modules is a diagnostic, never a thrown error", () => {
  const modules: Record<string, string> = {};
  for (let i = 0; i < 20000; i++) modules[`m::M${i}`] = `m::M${i + 1}.x`;

  modules["m::M20000"] = "out let x = 1;";
  expect(outcomeOf(interpretAndCompileTuffModules("m::M0", modules))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooLong } });
});

test("a module cannot close its block and declare another", () => {
  expect(
    outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.x + src::Evil.y", "src::Lib": "out let x = 1; this } out module Evil { out let y = 2;" })),
  ).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, input: "src::Lib" } });
});

test("folders are ordered by what they reach, not by when they are first reached", () => {
  expect(
    outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": guarded("plusI32(src::A.a, src::B.b)"), "src::A": "out let a = 1;", "src::B": "out let b = other::C.c;", "other::C": "out let c = 2;" })),
  ).toEqual({ ok: true, value: 3 });
});

test("a module with no folder is reached by its name", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("Main", { Main: "Lib.x", Lib: "out let x = 100;" }))).toEqual({ ok: true, value: 100 });
});

test("an error in the linked program names the entry", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.x", "src::Lib": "out let x = nope;" }))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownIdentifier, input: "src::Main" },
  });
});

test("an unreadable character in a module names that module", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.x", "src::Lib": "@" }))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownCharacter, input: "src::Lib" },
  });
});

test('interpretAndCompileTuffModules("src::Main", ...) calls an out fn of a module it reaches', () => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.get()", "src::Lib": "out fn get() => 100;" }))).toEqual({ ok: true, value: 100 });
});

test('interpretAndCompileTuffModules("src::Main", ...) destructures a reference to a module it reaches', () => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "let &{ x } = src::Lib; *x", "src::Lib": "out let x = 100;" }))).toEqual({ ok: true, value: 100 });
});

test('interpretAndCompileTuffModules("src::Main", ...) calls an out fn bound by destructuring a reached module', () => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "let &{ get } = src::Lib; get()", "src::Lib": "out fn get() => 100;" }))).toEqual({ ok: true, value: 100 });
});

test("a module reads another in its own folder by its full path", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::A.a", "src::A": "out let a = src::B.b;", "src::B": "out let b = 1;" }))).toEqual({ ok: true, value: 1 });
});

test("a module reads another by a full path that shares only an outer folder", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("a::Main", { "a::Main": "a::x::A.a", "a::x::A": "out let a = a::y::B.b;", "a::y::B": "out let b = 1;" }))).toEqual({ ok: true, value: 1 });
});

const NATIVE_LIB = { nativeLib: "export function get() {\n  return 100;\n}\n" };
const IMPORT_GET = "let { extern get } = extern nativeLib; extern fn get() : I32; ";

test('interpretAndCompileTuffModules("src::Main", ...) calls a function of a TypeScript library', () => {
  const main = `
    // Where does 'get' come from?
    let { extern get } = extern nativeLib;

    // What's the Tuff signature of 'get'?
    extern fn get() : I32;

    get()
  `;
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": main }, NATIVE_LIB))).toEqual({ ok: true, value: 100 });
});

test("an out fn of a source module calls a function it imports", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.value()", "src::Lib": `${IMPORT_GET}out fn value() => get();` }, NATIVE_LIB))).toEqual({ ok: true, value: 100 });
});

test.each([
  ["let { extern get } = extern nativeLib; 1", NATIVE_LIB, InterpretTuffReason.MalformedExpression],
  ["let { extern get } = extern; extern fn get() : I32; get()", NATIVE_LIB, InterpretTuffReason.MalformedExpression],
  ["let { extern get, get } = extern nativeLib; extern fn get() : I32; get()", NATIVE_LIB, InterpretTuffReason.MalformedExpression],
  ["let { extern get, other } = extern nativeLib; extern fn get() : I32; get()", NATIVE_LIB, InterpretTuffReason.MalformedExpression],
  ["extern fn get() : I32; get()", NATIVE_LIB, InterpretTuffReason.HostFailure],
  [`${IMPORT_GET}get()`, {}, InterpretTuffReason.HostFailure],
  [`${IMPORT_GET}get()`, { nativeLib: "export const other = 1;" }, InterpretTuffReason.HostFailure],
  [`${IMPORT_GET}get()`, { nativeLib: "export function (" }, InterpretTuffReason.HostFailure],
  [`${IMPORT_GET}get()`, { nativeLib: "throw new Error('no');" }, InterpretTuffReason.HostFailure],
])("a bad native import or library is a diagnostic: %p %p", (main, natives, reason) => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": main }, natives))).toMatchObject({ ok: false, error: { reason } });
});

test.each([
  "module.exports = { get get() { throw new Error('boom'); } };",
  "module.exports = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('boom'); } });",
  "throw { toString() { throw 1; } };",
  "throw Object.create(null);",
])("a library that throws is a diagnostic, never a thrown error: %s", (nativeLib) => {
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": `${IMPORT_GET}get()` }, { nativeLib }))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.HostFailure },
  });
});

test("a library function is called with module.exports as this", () => {
  const nativeLib = "module.exports = { n: 100, get() { return this.n; } };";
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": `${IMPORT_GET}get()` }, { nativeLib }))).toEqual({ ok: true, value: 100 });
});

test("an import inside a block does not serve an extern fn outside it", () => {
  const main = `let a = { ${IMPORT_GET}get() }; extern fn get() : I32; get() + a`;
  expect(outcomeOf(interpretAndCompileTuffModules("src::Main", { "src::Main": main }, NATIVE_LIB))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.HostFailure, cause: expect.stringContaining("has no import before it") },
  });
});

test("a module name inside a block comment reaches no module", () => {
  expect(outcomeOf(interpretAndCompileTuffModules("Main", { Main: "/* B.x */ 1", B: "@@@" }))).toEqual({ ok: true, value: 1 });
});

test("an unclosed block comment in a reached module is a diagnostic", () => {
  const result = outcomeOf(interpretAndCompileTuffModules("Main", { Main: "lib::A.x", "lib::A": "out let x = 1; /* open" }));

  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, cause: expect.stringContaining("is never closed") } });
});

test.each<[Record<string, string>, string]>([
  [{ Main: "let a = lib::A.x;\nlet b = ;\nb", "lib::A": "out let x = 1;" }, "line 2, column 9 of module Main"],
  [{ Main: "lib::A.y", "lib::A": "out let x = 1;\nout let y = ;" }, "line 2, column 13 of module lib::A"],
  [{ Main: "lib::B.y", "lib::A": "out let x = 1;", "lib::B": "out let y = lib::A.x + ;" }, "line 1, column 24 of module lib::B"],
])("a syntax error in the module set %p is placed at %p", (modules, position) => {
  expect(outcomeOf(interpretAndCompileTuffModules("Main", modules))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(position) } });
});

const TYPES = "out struct Ok<T> { value : T }\nout struct Err<X> { error : X }\nout type Result<T, X> = Ok<T> | Err<X>;\nout type Id = I32;\nout copy struct P { x : I32 }\n";
const USE = "fn make() : Result<I32, Bool> => Ok<I32> { value : 7I32 }; match (make()) { case Ok<I32> { value } => value; case Err<Bool> { error } => 0I32; }";

test.each<[Record<string, string>, string, number]>([
  [{ Types: TYPES }, `let { Result, Ok, Err } = Types; ${USE}`, 7],
  [{ Types: TYPES }, `let &{ Result, Ok, Err } = Types; ${USE}`, 7],
  [{ Types: TYPES }, "let x : Types::Id = 3I32; let p = Types::P { x : x }; p.x", 3],
  [{ Types: TYPES }, "let { Id : Num } = Types; let x : Num = 3I32; x", 3],
  [{ "a::Types": TYPES }, "let { Id } = a::Types; let x : Id = 4I32; x", 4],
  [{ "a::Types": TYPES }, "let x : a::Types::Id = 4I32; x", 4],
  [{ Types: `${TYPES}out fn get() => 5I32;` }, "let { Id, get } = Types; let x : Id = get(); x", 5],
  [{ Types: TYPES, Lib: "let { Id } = Types;\nout fn get() : Id => 9I32;" }, "Lib.get()", 9],
])("a module's types are taken by a pattern or a path: %#", (modules, Main, value) => {
  expect(outcomeOf(interpretAndCompileTuffModules("Main", { ...modules, Main }, {}))).toEqual({ ok: true, value: value });
});

test.each<[string, string]>([
  ["let { Id } = Types; let { Id } = Types; 1", "is already declared"],
  ["let { Nope } = Types; 1", "has no field or method named"],
  ["let x : Id = 1I32; x", "no type named \"Id\""],
])("a module's types are not taken: %p", (Main, cause) => {
  const result = outcomeOf(interpretAndCompileTuffModules("Main", { Types: TYPES, Main }, {}));
  expect(result.ok ? "" : result.error.message).toContain(cause);
});

test("a module cannot declare one name as a type and an out fn", () => {
  const result = outcomeOf(interpretAndCompileTuffModules("Main", { Types: `${TYPES}out fn Id() => 1;`, Main: "let { Id } = Types; 1" }, {}));
  expect(result.ok).toBe(false);
});

test.each([
  "module R { out let v = 1; this } struct S { v : I32 } fn h(R : S) : I32 => R.v; h(S { v : 7 })",
  "module R { out let v = 1; this } struct S { v : I32 } let f = (R : S) => R.v; f(S { v : 7 })",
])("interpretTuff(%p) refuses a parameter named as a module (reviewer-provided)", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { cause: expect.stringContaining("is a module") } });
});

test("a renamed taken struct is suggested by its path (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("module R { out struct Ok { v : I32 } } let { Ok: Good } = R; Good { v : 2 }.v"));
  expect(!result.ok && result.error.fix).toContain("R::Ok {");
});

test("a struct pattern on a local does not reach a module of the same name (reviewer-provided)", () => {
  const entry = "struct P { a : I32 } let lib = P { a : 1 }; let P { a } = lib; a";
  // A let takes no struct name before its pattern, so this is refused for that, and not for reaching the module lib.
  const result = outcomeOf(interpretAndCompileTuffModules("E", { E: entry, lib: "out fn q() => 1;" }, {}));
  expect(result.ok ? "" : result.error.cause).toContain('where "=" is required');
});

test.each([
  "module R { out type N = I32; } { let { N } = R; } 1",
  "if (true) { type A = I32; } 1",
])("interpretTuff(%p) says the braces hold only declarations (reviewer-provided)", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { cause: expect.stringContaining("only declarations") } });
});

test("an imported interface of a native library is a struct", () => {
  const lib = `export interface Container<T> {
  value : T;
}`;
  const index = `let { extern Container } = extern lib;

// Container is not declared again: its types are all ones that Tuff has.
let myInstance = Container<I32> {
  value : 100
};
myInstance.value`;

  expect(outcomeOf(interpretAndCompileTuffModules("Index", { Index: index }, { lib }))).toEqual({ ok: true, value: 100 });
});

test("an import takes interfaces and functions together, whatever order it lists them in", () => {
  const lib = `export interface Ok<T> { value : T }
export interface Pair<A> { first: Ok<A>; done: boolean; use: (x: A) => void }
export function make(): number { return 4; }`;
  const index = "let { extern Pair, extern Ok, extern make } = extern lib; extern fn make() : I32; let p = Pair<I32> { first : Ok<I32> { value : make() }, done : false, use : (x : I32) => {} }; p.first.value";

  expect(outcomeOf(interpretAndCompileTuffModules("Index", { Index: index }, { lib }))).toEqual({ ok: true, value: 4 });
});

test.each<[string, string]>([
  ["export interface Bad { n: number }", 'its field "n" has a type with no Tuff form'],
  ["export interface Bad { n?: boolean }", 'its field "n" is optional'],
  ["export interface Bad { f(): void }", "a member of it is not a plain field"],
  ["export interface Bad extends Other {}", "it extends another type"],
  ["export interface Bad<T = boolean> { v: T }", "a type parameter of it has a constraint or a default"],
])("an import of %p is refused", (lib, part) => {
  const result = outcomeOf(interpretAndCompileTuffModules("Index", { Index: "let { extern Bad } = extern lib; 1" }, { lib }));

  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.HostFailure } });
  if (!result.ok) expect(result.error.cause).toContain(part);
});

test("a field of the type true or false holds that value", () => {
  const lib = `export interface Ok<T> { readonly ok: true; readonly value: T }
export interface Err { readonly ok: false; readonly code: boolean }`;
  const index = "let { extern Ok, extern Err } = extern lib; let a = Ok<I32> { ok : true, value : 42 }; let b = Err { ok : false, code : true }; if (a.ok && !b.ok) { a.value } else { 0 }";

  expect(outcomeOf(interpretAndCompileTuffModules("Index", { Index: index }, { lib }))).toEqual({ ok: true, value: 42 });
});

test.each<[string]>([["false"], ["yes"]])("a field of the type true is not given %s", (value) => {
  const index = `let { extern Flag } = extern lib; let yes = true; Flag { ok : ${value} }; 1`;
  const result = outcomeOf(interpretAndCompileTuffModules("Index", { Index: index }, { lib: "export interface Flag { ok: true }" }));

  expect(result).toMatchObject({ ok: false });
  if (!result.ok) expect(result.error.cause).toContain('the field "ok" must be true');
});

const lib = "export interface Ok<T> { value : T }";
const imp = "let { extern Ok } = extern lib; ";

test("two modules that import an interface share one struct", () => {
  const modules = { A: `${imp}out fn get() => Ok<I32> { value : 1 };`, Index: `${imp}let x : Ok<I32> = A.get(); x.value` };
  expect(outcomeOf(interpretAndCompileTuffModules("Index", modules, { lib }))).toEqual({ ok: true, value: 1 });
});

test("an interface may be imported again in an inner block", () => {
  const index = `${imp}fn f() : I32 => { ${imp}Ok<I32> { value : 1 }.value } f()`;
  expect(outcomeOf(interpretAndCompileTuffModules("Index", { Index: index }, { lib }))).toEqual({ ok: true, value: 1 });
});

test.each<[string, string]>([
  ["let {\n extern Ok\n} = extern lib;\nlet a = ;\n1", "line 4, column 9"],
  [`${imp}let a = ; 1`, "line 1, column 41"],
  ["let { extern Ok, extern Ok } = extern lib; 1", "is imported twice"],
])("interpretTuff(%p) reports %p", (index, part) => {
  const result = outcomeOf(interpretAndCompileTuffModules("Index", { Index: index }, { lib }));
  expect(result.ok ? "" : result.error.cause).toContain(part);
});

test.each<[string, string, string]>([
  ["A", "export interface A { x: boolean } export interface A { y: boolean }", "declared more than once"],
  ["A", "export interface A { type: boolean }", '"type"'],
  ["A", "export interface A { $x: boolean }", '"$x"'],
  ["Bool", "export interface Bool { a: boolean }", '"Bool"'],
  ["A", "export interface A<U8> { a: U8 }", '"U8"'],
  ["A", `export interface A { x: ${"(".repeat(20000)}boolean${")".repeat(20000)} }`, "nest"],
  ["P", "export interface P { o: O } export interface O { v: boolean }", "import"],
  ["P, extern Q", "export interface P { q: Q } export interface Q { p: P }", "hold"],
])("an import of %s from a library that no struct can hold is refused", (names, lib, part) => {
  const result = outcomeOf(interpretAndCompileTuffModules("Index", { Index: `let { extern ${names} } = extern lib; 1` }, { lib }));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.HostFailure } });
  if (result.ok) return;

  expect(result.error.cause).toContain('native library "lib"');
  expect(result.error.cause).toContain(part);
});

test("the reason for a refused field names the literal types that work", () => {
  const result = outcomeOf(interpretAndCompileTuffModules("Index", { Index: "let { extern Bad } = extern lib; 1" }, { lib: "export interface Bad { ok: 1 }" }));
  expect(result.ok ? "" : result.error.why).toContain("true or false");
});

test("a parenthesized literal type holds its value", () => {
  const lib = "export interface Flag { ok: ((true)) }";
  const index = "let { extern Flag } = extern lib; if (Flag { ok : true }.ok) { 1 } else { 0 }";
  expect(outcomeOf(interpretAndCompileTuffModules("Index", { Index: index }, { lib }))).toEqual({ ok: true, value: 1 });
});

test("a module may import a library that has its own path", () => {
  const modules = { "a::b": "let { extern get } = extern a::b; extern fn get() : I32; out fn g() => get();", Index: "a::b.g()" };
  expect(outcomeOf(interpretAndCompileTuffModules("Index", modules, { "a::b": "export function get() { return 5; }" }))).toEqual({ ok: true, value: 5 });
});
