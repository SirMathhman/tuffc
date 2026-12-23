import { expect, test } from "bun:test";
import { interpretAndCompileTuffModules, interpretTuff } from "../../index.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { ok } from "../../src/diagnostics/result.ts";

test('interpretAndCompileTuffModules("lib::Main", ...) returns the value of the entry module', () => {
  expect(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "let x = 100; x" })).toEqual(ok(100));
});

test("an entry that names no source module is a diagnostic", () => {
  expect(interpretAndCompileTuffModules("constructor", { "lib::Main": "1" })).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownModule, cause: 'no source module is named "constructor"' },
  });
});

test("a source module that is not the entry is not read", () => {
  expect(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "1", "lib::Other": "let" })).toEqual(ok(1));
});

test("an entry module fails as its source does on its own", () => {
  const alone = interpretTuff("missing");
  expect(alone.ok).toBe(false);
  expect(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "missing" })).toEqual(alone);
});

test('interpretAndCompileTuffModules("src::Main", ...) reads a member of a module it reaches', () => {
  expect(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.x", "src::Lib": "out let x = 100;" })).toEqual(ok(100));
});

test("modules that reach each other form a cycle, which is a diagnostic", () => {
  expect(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "lib::A.x", "lib::A": "out let x = lib::B.y;", "lib::B": "out let y = lib::A.x;" })).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ModuleCycle },
  });
});

test("folders that reach each other cannot be ordered, which is a layout diagnostic", () => {
  expect(
    interpretAndCompileTuffModules("src::Main", { "src::Main": "src::A.a", "src::A": "out let a = other::C.c;", "other::C": "out let c = src::B.b;", "src::B": "out let b = 1;" }),
  ).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ModuleLayout } });
});

test("a long chain of modules is a diagnostic, never a thrown error", () => {
  const modules: Record<string, string> = {};
  for (let i = 0; i < 20000; i++) modules[`m::M${i}`] = `m::M${i + 1}.x`;

  modules["m::M20000"] = "out let x = 1;";
  expect(interpretAndCompileTuffModules("m::M0", modules)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooLong } });
});

test("a module cannot close its block and declare another", () => {
  expect(
    interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.x + src::Evil.y", "src::Lib": "out let x = 1; this } out module Evil { out let y = 2;" }),
  ).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, input: "src::Lib" } });
});

test("folders are ordered by what they reach, not by when they are first reached", () => {
  expect(
    interpretAndCompileTuffModules("src::Main", { "src::Main": "src::A.a + src::B.b", "src::A": "out let a = 1;", "src::B": "out let b = other::C.c;", "other::C": "out let c = 2;" }),
  ).toEqual(ok(3));
});

test("a module with no folder is reached by its name", () => {
  expect(interpretAndCompileTuffModules("Main", { Main: "Lib.x", Lib: "out let x = 100;" })).toEqual(ok(100));
});

test("an error in the linked program names the entry", () => {
  expect(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.x", "src::Lib": "out let x = nope;" })).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownIdentifier, input: "src::Main" },
  });
});

test("an unreadable character in a module names that module", () => {
  expect(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.x", "src::Lib": "@" })).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownCharacter, input: "src::Lib" },
  });
});

test('interpretAndCompileTuffModules("src::Main", ...) calls an out fn of a module it reaches', () => {
  expect(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::Lib.get()", "src::Lib": "out fn get() => 100;" })).toEqual(ok(100));
});

test('interpretAndCompileTuffModules("src::Main", ...) destructures a reference to a module it reaches', () => {
  expect(interpretAndCompileTuffModules("src::Main", { "src::Main": "let &{ x } = src::Lib; *x", "src::Lib": "out let x = 100;" })).toEqual(ok(100));
});

test('interpretAndCompileTuffModules("src::Main", ...) calls an out fn bound by destructuring a reached module', () => {
  expect(interpretAndCompileTuffModules("src::Main", { "src::Main": "let &{ get } = src::Lib; get()", "src::Lib": "out fn get() => 100;" })).toEqual(ok(100));
});

test("a module reads another in its own folder by its full path", () => {
  expect(interpretAndCompileTuffModules("src::Main", { "src::Main": "src::A.a", "src::A": "out let a = src::B.b;", "src::B": "out let b = 1;" })).toEqual(ok(1));
});

test("a module reads another by a full path that shares only an outer folder", () => {
  expect(interpretAndCompileTuffModules("a::Main", { "a::Main": "a::x::A.a", "a::x::A": "out let a = a::y::B.b;", "a::y::B": "out let b = 1;" })).toEqual(ok(1));
});
