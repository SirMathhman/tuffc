import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";

const FNS = "async fn one() : U8 => 1U8; async fn two() : U8 => { 2U8 } async fn hi() : Void => {} ";

test.each<[string, number]>([
  ["let mut r : U8 = 0U8; one(x => { r = x; }); r", 1],
  ["async fn f() : U8 => { let a = await one(); let b : U8 = await two(); if (a <= U8::MAX - b) { a + b } else { 0U8 } } let mut r : U8 = 0U8; f(x => { r = x; }); r", 3],
  ["async fn f() : Void => { await hi(); await hi(); } let mut n = 0; f(() => { n = 7; }); n", 7],
  ["async fn id<T>(v : T) : T => v; async fn f() : U8 => { let a = await id(4U8); a } let mut r : U8 = 0U8; f(x => { r = x; }); r", 4],
  ["fn cps(k : (U8) => Void) : Void => { k(5U8); }; async fn f() : U8 => { let a = await cps(); a } let mut r : U8 = 0U8; f(x => { r = x; }); r", 5],
])("interpretTuff(%p) is ok with %p", (input, value) => {
  expect(interpretAndCompileTuff(`${FNS}${input}`)).toEqual(ok(value));
});

test.each<[string, string]>([
  ["let x = await one(); x", "not a statement of an async fn's body"],
  ["async fn f() : U8 => { 1U8 + await one() } 1", "not a statement of an async fn's body"],
  ["async fn f() : U8 => { if (true) { await hi(); } 1U8 } 1", "not a statement of an async fn's body"],
  ["async fn f() : U8 => { let a = await one(); a; } 1", "has no final expression"],
  ["async fn f() : Void => 1U8; 1", "its result is Void"],
  ["async fn f() => 1U8; 1", "has no written result type"],
  ["async fn f() : U8 1U8; 1", 'where "=>" is required'],
  ["async fn f() : U8 => 1U8 1", 'where ";" is required'],
  ["async fn f() : U8 => { let mut a = await one(); a } 1", "where a name is required"],
  ["async fn f() : U8 => { let a = await one; a } 1", "is not a call"],
  ["async fn f() : U8 => { let a = await one() a } 1", "after an await"],
])("interpretTuff(%p) is malformed: %p", (input, cause) => {
  expect(interpretAndCompileTuff(`${FNS}${input}`)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, cause: expect.stringContaining(cause) } });
});
