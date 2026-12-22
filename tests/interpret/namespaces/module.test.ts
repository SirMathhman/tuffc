import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["module MySingleton { out let mut amount = 0; out fn increment() : &mut MySingleton.this => { amount += 1; MySingleton.this }; this } MySingleton.increment().increment().amount", 2],
  ["module M { out let mut n = 0; out fn bump() : Void => { n += 1; }; this } M.bump(); M.bump(); M.n", 2],
  ["module M { out let x = 2; out fn get() => x; this } M.get()", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  ["module M { out let x = 2; out fn get() => x; } 1", InterpretTuffReason.MalformedExpression, "does not end in this"],
  ["module M { out let x = 2; this } module M { this } 1", InterpretTuffReason.MalformedExpression, "is already declared"],
])("interpretTuff(%p) fails with %p", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
