import { expect, test } from "bun:test";
import { locate } from "../../main/ts/core/diagnostics/locate.ts";
import { interpretAndCompileTuff } from "../../main/ts/interpret/interpret-tuff.ts";
import { outcomeOf } from "./outcome.ts";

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

test("a control or direction character is shown as ?, so it cannot act on a terminal", () => {
  expect(locate("\u001b\u202ex ;", 4)).toBe("line 1, column 5\n  1 | ??x ;\n    |     ^");
});

test("the snippet ends the message and does not break the cause", () => {
  const result = outcomeOf(interpretAndCompileTuff("module M { fn f() => 1; } 1"));
  expect(result).toMatchObject({ ok: false, error: { cause: "the fn at line 1, column 12 is written in a module, where every member must be out fn" } });
  if (!result.ok) expect(result.error.message.endsWith("\n  1 | module M { fn f() => 1; } 1\n    |            ^^")).toBe(true);
});

test.each<[string, string]>([
  ["module M { fn f() => 1; } 1", "the fn at line 1, column 12"],
  ["let mut a = [1]; a[0] += 1; a[0]", "a compound assignment operator at line 1, column 23"],
])("%p is placed by the character, not by the token", (source, wanted) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(wanted) } });
});
