import { expect, test } from "bun:test";
import { tokenize, TokenKind } from "../../../main/ts/core/syntax/base/tokenize.ts";
import { outcomeOf } from "../outcome.ts";

test.each<[string, TokenKind]>([
  ["=", TokenKind.Equals],
  [";", TokenKind.Semicolon],
  ["(", TokenKind.OpenParen],
  [")", TokenKind.CloseParen],
  ["{", TokenKind.OpenBrace],
  ["}", TokenKind.CloseBrace],
])("the punctuation %p is tokenized as %p", (text, kind) => {
  const result = outcomeOf(tokenize(text));
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`expected ${text} to tokenize`);

  expect(result.value.map((token) => token.kind)).toEqual([kind]);
});

/** The kinds of the tokens that source tokenizes to, which must succeed. */
function kindsOf(source: string): TokenKind[] {
  const result = outcomeOf(tokenize(source));
  if (!result.ok) throw new Error(`expected ${JSON.stringify(source)} to tokenize: ${result.error.message}`);

  return result.value.map((token) => token.kind);
}

test("a block comment is dropped wherever it is", () => {
  expect(kindsOf("1 /* note */ + 2")).toEqual([TokenKind.Number, TokenKind.Operator, TokenKind.Number]);
});

test("a block comment may run over several lines", () => {
  expect(kindsOf("1 /* a\nb\n*/ 2")).toEqual([TokenKind.Number, TokenKind.Number]);
});

test("a block comment is not a comment inside text", () => {
  expect(kindsOf('"/* a */"')).toEqual([TokenKind.Text]);
});

test("a block comment ends at the first */, and does not nest", () => {
  expect(kindsOf("1 /* a /* b */ 2")).toEqual([TokenKind.Number, TokenKind.Number]);
});

test("an unclosed block comment is an error", () => {
  const result = outcomeOf(tokenize("1 /* never closed"));
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected an unclosed block comment to be an error");

  expect(result.error.message).toContain("the block comment that opens at line 1, column 3");
});

test.each<[string]>([["1 // /*\n2"], ["1 /* // */ 2"], ["1 //* note\n2"], ["1 /**/ 2"]])("%p holds one comment between two numbers", (source) => {
  expect(kindsOf(source)).toEqual([TokenKind.Number, TokenKind.Number]);
});
