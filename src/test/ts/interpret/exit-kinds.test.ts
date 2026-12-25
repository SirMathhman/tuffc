import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../main/ts/core/diagnostics/result.ts";
import { emitProgram } from "../../../main/ts/compile/js/emit.ts";
import { frontEnd } from "../../../main/ts/interpret/front-end.ts";
import type { TypeTable } from "../../../main/ts/core/semantics/state/query.ts";
import { exitProblem } from "../../../main/ts/core/semantics/checking/values/exit-problem.ts";
import { outcomeOf } from "../outcome.ts";

test.each<[string]>([
  ["1USize"],
  ["300I64"],
  ["\"hi\".length"],
])("a program that ends with the 64-bit or length value %p is refused before the run", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TooLarge, cause: expect.stringContaining("±9007199254740991") },
  });
});

test("a program that ends with a struct is refused before the run", () => {
  expect(outcomeOf(interpretAndCompileTuff("struct P { v : U8 } let x: U8 | P = 1U8; x"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch, cause: expect.stringContaining("the program ends with a struct P") },
  });
});

test("a program whose exit kind is unknown is refused with what, where, why and how", () => {
  expect(exitProblem("let f = x; f", undefined)).toMatchObject({
    reason: InterpretTuffReason.TypeMismatch,
    file: expect.any(String),
    input: "let f = x; f",
    cause: expect.stringContaining("not known before running"),
    why: expect.any(String),
    fix: expect.any(String),
  });
});

test("a boolean exit returns 1 or 0", () => {
  expect(outcomeOf(interpretAndCompileTuff("true"))).toEqual({ ok: true, value: 1 });
  expect(outcomeOf(interpretAndCompileTuff("false"))).toEqual({ ok: true, value: 0 });
});

test("a char exit returns its code", () => {
  expect(outcomeOf(interpretAndCompileTuff("'a'"))).toEqual({ ok: true, value: 97 });
});

test("a union of number members exits with its number", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x : U8 | I32 = 1U8; x"))).toEqual({ ok: true, value: 1 });
});

test("a compiled boolean exit is written as 1 or 0", () => {
  const types: TypeTable = new Map();
  const tree = outcomeOf(frontEnd("1I32 == 1I32", [], undefined, types));
  expect(tree.ok).toBe(true);
  const body = tree.ok ? outcomeOf(emitProgram(tree.value, types)) : undefined;
  expect(body).toMatchObject({ ok: true });
  expect(JSON.stringify(body)).toContain("? 1 : 0");
});
