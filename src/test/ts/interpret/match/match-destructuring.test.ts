import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

const POINT = "struct P { x : U8, y : U8 } let p = P { x : 1U8, y : 2U8 }; ";

test.each<[string, number]>([
  ["let arr = [1U8, 2U8]; match (arr) { case [a, b] => plusU8(a, b); case _ => 0U8; }", 3],
  ["let arr = [1U8, 2U8, 3U8]; match (arr) { case [a, b, c] => c; case _ => 9U8; }", 3],
  ["let arr = [1U8, 2U8]; match (arr) { case [_, b] => b; case _ => 0U8; }", 2],
  [`${POINT}match (p) { case { x, y } => plusU8(x, y); }`, 3],
  [`${POINT}match (p) { case { y } => y; }`, 2],
  [`${POINT}match (p) { case { x: a } => a; }`, 1],
  [`${POINT}let mut n = 0U8; match (p) { case { x, y } => { n = x; n }; }`, 1],
  ["let arr = [true, false]; match (arr) { case [a, b] => a; case _ => false; }", 1],
  ["let v = [1U8, 2U8]; match (v) { case [a, b] => a; case _ => 0U8; }", 1],
  ["let arr = [1U8, 2U8]; let n = match (arr) { case [a, b] => a; case _ => 0U8; }; n", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["let n = 1U8; match (n) { case 1U8 => 1U8; }", InterpretTuffReason.MalformedExpression, "do not cover every value"],
  ["let arr = [1U8, 2U8]; match (arr) { case [a, b, c] => a; case _ => 0U8; }", InterpretTuffReason.TypeMismatch, "3 parts"],
  ["let arr = [1U8, 2U8]; match (arr) { case 1 => 1; case _ => 0; }", InterpretTuffReason.TypeMismatch, "match needs a number, boolean, char, text, array, or struct"],
  ["let arr = [1U8, 2U8, 3U8]; match (arr) { case [a, b] => a; case _ => 9U8; }", InterpretTuffReason.TypeMismatch, "2 parts"],
  ["let n = 1U8; match (n) { case [a, b] => a; case _ => 0U8; }", InterpretTuffReason.TypeMismatch, "array or struct shape"],
  ["let arr = [1U8, 2U8]; let n = match (arr) { case [a, b] => a; case _ => 0U8; }; a", InterpretTuffReason.UnknownIdentifier, "named \"a\""],
  [`${POINT}match (p) { case { z } => 1U8; case _ => 0U8; }`, InterpretTuffReason.TypeMismatch, "z"],
  ["let v = [1U8, 2U8]; match (v) { case [_, _] => 1U8; case [a, b] => a; }", InterpretTuffReason.MalformedExpression, "can never run"],
  ["let v = [1U8, 2U8]; match (v) { case [a, b] => a; case [c, d] => d; }", InterpretTuffReason.MalformedExpression, "can never run"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("a match that binds copy elements leaves the array usable", () => {
  expect(outcomeOf(interpretAndCompileTuff("let arr = [1U8, 2U8]; let n = match (arr) { case [a, b] => a; case _ => 0U8; }; let c = arr; 0"))).toMatchObject({ ok: true, value: 0 });
});
