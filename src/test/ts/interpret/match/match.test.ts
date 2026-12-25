import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { ExprKind, type MatchExpr } from "../../../../main/ts/core/syntax/base/ast.ts";
import { evaluate } from "../../../../main/ts/core/semantics/evaluate.ts";
import { evaluateMatch } from "../../../../main/ts/core/semantics/control/match.ts";
import { rootScope } from "../../../../main/ts/core/semantics/state/scope.ts";
import { outcomeOf } from "../../outcome.ts";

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
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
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
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

test("a duplicate boolean case is allowed, and the first matching case wins (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("match (true) { case true => 1; case false => 2; case true => 3; }"))).toEqual({ ok: true, value: 1 });
});

test.each<string>([
  "match (1U8) { case 1U16 => 2; case _ => 3; }",
  "let mut z = 1; match (z) { case 1 => { z = true; 1 }; case _ => 2; }",
])("interpretTuff(%p) is a type mismatch (reviewer-provided)", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});

test("an assignment as a case value says to wrap it in a block (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("let mut n = 0; match (1) { case 1 => n += 1; case _ => 0; }"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  expect(result.ok ? "" : result.error.fix).toContain("block");
});

test("the runtime no-case diagnostic fires when no case matches a value (reviewer-provided backstop)", () => {
  const expr: MatchExpr = {
    kind: ExprKind.Match,
    scrutinee: { kind: ExprKind.Boolean, value: false },
    arms: [{ pattern: { kind: ExprKind.Boolean, value: true }, value: { kind: ExprKind.Literal, value: 1n, suffix: "" } }],
  };
  const result = outcomeOf(evaluateMatch("match (false) { case true => 1; }", expr, rootScope(), evaluate));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
});
