import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/reason.ts";
import { interpretAndCompileTuffModules, interpretTuff } from "../../../../index.ts";
import { outcomeOf } from "../../outcome.ts";

/** Each program runs through both backends, which must agree. */
test.each([
  ["module A { out fn a() => 7I32; } module B { out fn b() => A.a(); } B.b()", 7],
  ["module A { out let mut n = 0I32; out fn bump() : Void => { n = 5I32; } } module B { out fn b() : Void => { A.bump(); } } B.b(); A.n", 5],
  ["module A { out fn a() => 7I32; } module B { out fn first() => A.a(); out fn b() => first(); } module C { out fn c() => B.b(); } C.c()", 7],
])("a module's fn calls a fn of a sibling module block: %s", (source, value) => {
  expect(outcomeOf(interpretTuff(source))).toEqual({ ok: true, value });
});

test.each([
  ["out fn a() => 7I32;", "out fn b() => lib::A.a();", "lib::B.b()", 7],
  ["out let mut n = 0I32; out fn bump() : Void => { n = 5I32; }", "out fn b() : Void => { lib::A.bump(); }", "lib::B.b(); lib::A.n", 5],
])("a module's fn calls a fn of a sibling source module: %s", (a, b, main, value) => {
  expect(outcomeOf(interpretAndCompileTuffModules("Main", { Main: main, "lib::A": a, "lib::B": b }))).toEqual({ ok: true, value });
});

const A = "module A { out let mut n = 0I32; out fn bump() : Void => { n = 5I32; } out fn get() => n; } ";

test.each([
  ["module B { out fn b() => A.n; } B.b()", "as a value"],
  ["module B { out fn b() : Void => { A.n = 1I32; } } B.b(); 0", "as a value"],
  ["module B { out fn b() => { let f = () => A.get(); f() }; } B.b()", "inside a closure"],
  ["module B { out fn b() => A.get(); } let { b } = B; b()", "cannot be taken as a value"],
])("a module reaches a sibling only by calling it: %s", (rest, cause) => {
  const result = outcomeOf(interpretTuff(A + rest));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("a call that changes a sibling ends a reference into it", () => {
  const result = outcomeOf(interpretTuff(`${A}module B { out fn b() : Void => { A.bump(); } } let &{ n } = A; B.b(); *n`));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.reason).toBe(InterpretTuffReason.ReferenceMisuse);
});
