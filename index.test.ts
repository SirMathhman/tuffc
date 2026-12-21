import { expect, test } from "bun:test";
import { interpretTuff } from "./index.ts";

test('interpretTuff("1") returns 1', () => {
  expect(interpretTuff("1")).toBe(1);
});

test("interpretTuff throws for input that is not a decimal integer", () => {
  expect(() => interpretTuff("abc")).toThrow("not a decimal integer");
});
