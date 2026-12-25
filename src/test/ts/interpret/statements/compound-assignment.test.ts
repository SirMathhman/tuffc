import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test("let mut x = 1; x += 2; x => 3", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; x += 2; x"))).toEqual({ ok: true, value: 3 });
});

test.each<[string, number]>([
  ["let mut x = 6; x -= 1; x", 5],
  ["let mut x = 6; x *= 2; x", 12],
  ["let mut x = 6; x /= 4; x", 1],
  ["let mut x = 1; x += 1 + 2; x", 4],
  ["let mut x = 0; if (true) x += 2; else x -= 2; x", 2],
  ["let mut x = 1; let mut y = &mut x; *y += 2; x", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test("a compound assignment to a boolean is a type mismatch", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut b = true; b += 1; b"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});

test("a compound assignment to an undeclared name is an unknown identifier", () => {
  expect(outcomeOf(interpretAndCompileTuff("y += 1; 1"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownIdentifier },
  });
});

test("a compound assignment to an immutable name is rejected", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 1; x += 2; x"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ImmutableAssignment },
  });
});

test("a compound assignment missing its ; suggests adding it", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; x += 2 x"))).toMatchObject({
    ok: false,
    error: { fix: expect.stringMatching(/;/) },
  });
});

test("a compound assignment used as a value suggests a statement", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; let y = x -= 2; y"))).toMatchObject({
    ok: false,
    error: { fix: expect.stringMatching(/statement/) },
  });
});

test("a compound assignment in a bare branch with ; runs the branch that is selected", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; if (true) x += 2; else x -= 1; x"))).toEqual({ ok: true, value: 2 });
});
