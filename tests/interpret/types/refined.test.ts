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
  ["let x : U8 >= 0 = 1; x", 1],
  ["let x : I32 != 0 = if (true) 1 else 2; x", 1],
  ["let x : I32 != 0 = { yield 1; 2 }; x", 1],
])("%s gives %p", (source, value) => {
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value });
});

test.each<[string, string]>([
  ["let x : I32 != 0 = 0; x", "0 is not allowed by I32 != 0"],
  ["let x : I32 < 10 = 10; x", "10 is not allowed by I32 < 10"],
  ["let x : I32 > 0 = 0; x", "0 is not allowed by I32 > 0"],
  ["let x : I32 != 0 = if (true) 1 else 0; x", "0 is not allowed by I32 != 0"],
  ["let y = 5; let x : I32 != 0 = y; x", "not a number literal"],
  ["let x : I32 != 0 = { yield 0; 1 }; x", "0 is not allowed by I32 != 0"],
  ["type N = I32; let x : N != 0 = 0; x", "0 is not allowed by I32 != 0"],
  ["let x : U8 > -5 = 5; x", "outside the range of U8"],
  ["let x : U8 < 1000 = 5; x", "outside the range of U8"],
  ["let mut x : I32 != 0 = 1; x = 0; x", "cannot take yet"],
  ["let mut x : U8 < 10 = 9; x += 5U8; x", "cannot take yet"],
  ["let mut x : I32 != 0 = 1; let r = &mut x; *r = 0; x", "cannot take yet"],
  ["let x : Char != 0 = 'a'; x", "refinement"],
  ["let x : &I32 != 0 = 0; x", "refinement"],
])("%s is an error that says %p", (source, text) => {
  const result = interpretAndCompileTuff(source);
  expect(result.ok).toBe(false);
  expect(!result.ok && result.error.message.includes(text)).toBe(true);
});

test("a let without a refinement is unchanged", () => {
  expect(interpretAndCompileTuff("let x : I32 = 0; x")).toEqual({ ok: true, value: 0 });
});
