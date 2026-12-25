import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["module MySingleton { out let mut amount = 0; out fn increment() : &mut MySingleton.this => { amount += 1; MySingleton.this }; this } MySingleton.increment().increment().amount", 2],
  ["module MySingleton {\n  out let mut amount = 0;\n\n  out fn increment() => {\n    amount += 1;\n    MySingleton.this\n  }\n\n  this\n}\n\nMySingleton\n  .increment()\n  .increment()\n  .amount", 2],
  ["module M { out let mut n = 0; out fn bump() : Void => { n += 1; }; this } M.bump(); M.bump(); M.n", 2],
  ["module M { out let x = 2; out fn get() => x; this } M.get()", 2],
  ["module M { out let x = 2; out fn get() => x; } M.get()", 2],
  ["module M {} 1", 1],
  ["module M { out let mut x = 2; } M.x = 3; M.x", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["module M { out let x = 2; } M()", InterpretTuffReason.MalformedExpression, "is a module, where a member or a reference is required"],
  ["module M { out let mut x = 2; } M = 3; 1", InterpretTuffReason.MalformedExpression, "is a module, so it cannot be assigned"],
  ["module M { out let x = 2; } let M = 1; 1", InterpretTuffReason.MalformedExpression, "is a module, so a let cannot declare its name again"],
  ["module M { out let x = 2; } fn M() : I32 => 1; 1", InterpretTuffReason.MalformedExpression, "is named as a module, so it cannot be declared"],
  ["module M { out let x = 2; } let a = M; 1", InterpretTuffReason.MalformedExpression, "is a module, where a member or a reference is required"],
  ["module M { fn h() : I32 => 1; } 1", InterpretTuffReason.MalformedExpression, "must be out fn"],
  ["module M { fn h() => 1; } 1", InterpretTuffReason.MalformedExpression, "must be out fn"],
  ["module M { fn h() : &mut M.this => M.this; } 1", InterpretTuffReason.MalformedExpression, "must be out fn"],
  ["module M { fn x(v : I32) : I32 => v; } 1", InterpretTuffReason.MalformedExpression, "must be out fn"],
  ["module M { out let x = 2; } module M {} 1", InterpretTuffReason.MalformedExpression, "is already declared"],
  ["module M this", InterpretTuffReason.MalformedExpression, "where \"{\" is required"],
  ["module M { out let mut n = 0; out fn bump() : Void => { n += 1; }; this } let g : &() => I32 = () => { M.bump(); 0 }; 1", InterpretTuffReason.TypeMismatch, ""],
])("interpretTuff(%p) fails with %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("a long duplicate module name is cut to the echo length", () => {
  const name = "AVeryLongModuleNameThatGoesOnAndOn";
  const result = outcomeOf(interpretAndCompileTuff(`module ${name} { out let x = 2; } module ${name} {} 1`));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.cause).toContain(`"${name.slice(0, 16)}...`);
});
