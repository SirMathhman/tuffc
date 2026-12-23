import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../src/interpret/interpret-tuff.ts";

test("a let with a refinement gives its literal value", () => {
  expect(interpretAndCompileTuff("let x : I32 != 0 = 100; x")).toEqual({ ok: true, value: 100 });
});

test.each<[string, number]>([
  ["let x : I32 == 5 = 5; x", 5],
  ["let x : I32 < 10 = 3; x", 3],
  ["let x : I32 <= 3 = 3; x", 3],
  ["let x : I32 > 0 = 1; x", 1],
  ["let x : I32 >= 0 = 0; x", 0],
  ["let x : I32 > -5 = 4; x", 4],
  ["let x : U8 != 0 = 255; x", 255],
])("%s gives %p", (source, value) => {
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value });
});

test.each<string>([
  "let x : I32 != 0 = 0; x",
  "let x : I32 < 10 = 10; x",
  "let x : I32 > 0 = -1; x",
  "let x : I32 != 0 = if (true) 1 else 0; x",
  "let y = 5; let x : I32 != 0 = y; x",
])("%s is an error", (source) => {
  const result = interpretAndCompileTuff(source);
  expect(result.ok).toBe(false);
});

test("the error names the refinement", () => {
  const result = interpretAndCompileTuff("let x : I32 != 0 = 0; x");
  expect(!result.ok && result.error.message.includes("I32 != 0")).toBe(true);
});

test("a let without a refinement is unchanged", () => {
  expect(interpretAndCompileTuff("let x : I32 = 0; x")).toEqual({ ok: true, value: 0 });
});
