import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test("let x = if (true) 2 else 3; x => 2", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = if (true) 2 else 3; x"))).toEqual({ ok: true, value: 2 });
});

test.each<[string, number]>([
  ["if (false) 2 else 3", 3],
  ["if (1 < 2) true else false", 1],
  ["1 + if (false) 2 else 3", 4],
  ["if (true) 2 else 3 + 1", 3],
  ["if (false) 2 else { 4 } * 2", 8],
  ["if (true) { let y = 5; y } else 0", 5],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test("only the selected branch runs", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut n = 0; if (true) 1 else { n = 9; 2 }"))).toEqual({ ok: true, value: 1 });
});

test("a non-boolean condition is a type mismatch", () => {
  expect(outcomeOf(interpretAndCompileTuff("if (1) 2 else 3"))).toMatchObject({
    ok: false,
    error: {
      reason: InterpretTuffReason.TypeMismatch,
      cause: expect.stringContaining("boolean is required"),
    },
  });
});

test("if without else is malformed", () => {
  expect(outcomeOf(interpretAndCompileTuff("if (true) 2"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("if is reserved and cannot be a name", () => {
  expect(outcomeOf(interpretAndCompileTuff("let if = 1; if"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test.each([
  "if (true) 2 else false",
  "if (false) 2 else true",
  "if (true) 2 else { let b = true; b }",
  "if (true) 1 else if (true) 2 else false",
])("branches of different types are a type mismatch in %p", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({
    ok: false,
    error: {
      reason: InterpretTuffReason.TypeMismatch,
      cause: expect.stringContaining("same type"),
    },
  });
});

test("a block branch with the same type as the other branch is accepted", () => {
  expect(outcomeOf(interpretAndCompileTuff("if (true) 2 else { let b = 3; b }"))).toEqual({ ok: true, value: 2 });
});

test("a missing else suggests adding else", () => {
  expect(outcomeOf(interpretAndCompileTuff("if (true) 2"))).toMatchObject({
    ok: false,
    error: { fix: expect.stringMatching(/else/) },
  });
});

test("an unparenthesized condition suggests parentheses", () => {
  expect(outcomeOf(interpretAndCompileTuff("if 1 < 2 2 else 3"))).toMatchObject({
    ok: false,
    error: { fix: expect.stringMatching(/parenthes/) },
  });
});
