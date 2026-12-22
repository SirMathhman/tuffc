import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let x = match (true) { case true => 1; case _ => 2; }; x", 1],
  ["match (false) { case true => 1; case _ => 2; }", 2],
  ["match (1) { case 1 => 10; case _ => 20; }", 10],
  ["match (2) { case 1 => 10; case _ => 20; }", 20],
  ["match (100U8) { case 100U8 => 1; case _ => 2; }", 1],
  ["match (100U8) { case 1 => 1; case _ => 2; }", 2],
  ["match (1U8) { case 1 => 1; case _ => 2; }", 1],
  ["match (true) { case true => 1; case false => 0; }", 1],
  ["match (true) { case false => 1; case true => 2; }", 2],
  ["match (1) { case _ => 5; }", 5],
  ["match (1 + 1) { case 2 => 3; case _ => 4; }", 3],
  ["match (1) { case 1 => true; case _ => false; }", 1],
  ["let x: U8 = match (true) { case true => 1; case _ => 2; }; x", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["match (1) { case 1 => 1; }", InterpretTuffReason.MalformedExpression],
  ["match (true) { case true => 1; }", InterpretTuffReason.MalformedExpression],
  ["match (1) { case _ => 1; case 2 => 2; }", InterpretTuffReason.MalformedExpression],
  ["match (1) { }", InterpretTuffReason.MalformedExpression],
  ["match (1) { case x => 1; }", InterpretTuffReason.MalformedExpression],
  ["match (1) { case 1 => 1 }", InterpretTuffReason.MalformedExpression],
  ["match 1 { case _ => 1; }", InterpretTuffReason.MalformedExpression],
  ["let match = 1; match", InterpretTuffReason.MalformedExpression],
  ["match (1) { case true => 1; case _ => 2; }", InterpretTuffReason.TypeMismatch],
  ["match (true) { case 1 => 1; case _ => 2; }", InterpretTuffReason.TypeMismatch],
  ["match (1U8) { case 1U16 => 1; case _ => 2; }", InterpretTuffReason.TypeMismatch],
  ["match (1) { case 1 => 1; case _ => true; }", InterpretTuffReason.TypeMismatch],
  ["match ([1, 2]) { case _ => 1; }", InterpretTuffReason.TypeMismatch],
  ["let x = 1; let r = &x; match (*r) { case true => 1; case false => 0; }", InterpretTuffReason.TypeMismatch],
  ["match (1U8) { case 300 => 1; case _ => 2; }", InterpretTuffReason.Overflow],
  ["let x: U8 = match (true) { case true => 1; case _ => 300; }; x", InterpretTuffReason.Overflow],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
