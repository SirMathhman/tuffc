import { expect, test } from "bun:test";
import { locate } from "../../main/ts/core/diagnostics/locate.ts";

test("an index at the start of the input is line 1, column 1, with one caret", () => {
  expect(locate("a", 0)).toBe("line 1, column 1\n  1 | a\n    | ^");
});

test("an index on a later line gives that line and its column", () => {
  expect(locate("ab\ncd", 4)).toBe("line 2, column 2\n  2 | cd\n    |  ^");
});

test("a token is marked by a run of letters, digits and underscores, or else by one other character", () => {
  expect(locate("extern get() : I32;", 7)).toBe("line 1, column 8\n  1 | extern get() : I32;\n    |        ^^^");
  expect(locate("[a, 3]", 4)).toBe("line 1, column 5\n  1 | [a, 3]\n    |     ^");
});

test("a line longer than the snippet is cut on each side, and marked with ...", () => {
  const long = `${"x".repeat(100)} P`;

  expect(locate(long, 101)).toBe(`line 1, column 102\n  1 | ...${"x".repeat(39)} P\n    |${" ".repeat(44)}^`);
});

test("an index at the end of the input points just after its last character", () => {
  expect(locate("abc", 3)).toBe("line 1, column 4\n  1 | abc\n    |    ^");
});

test("a CRLF line end is not part of the snippet", () => {
  expect(locate("let a = 1;\r\nb", 12)).toBe("line 2, column 1\n  2 | b\n    | ^");
});
