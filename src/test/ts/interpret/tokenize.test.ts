import { expect, test } from "bun:test";
import { tokenize, TokenKind } from "../../../main/ts/core/syntax/base/tokenize.ts";

test.each<[string, TokenKind]>([
  ["=", TokenKind.Equals],
  [";", TokenKind.Semicolon],
  ["(", TokenKind.OpenParen],
  [")", TokenKind.CloseParen],
  ["{", TokenKind.OpenBrace],
  ["}", TokenKind.CloseBrace],
])("the punctuation %p is tokenized as %p", (text, kind) => {
  const result = tokenize(text);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`expected ${text} to tokenize`);

  expect(result.value.map((token) => token.kind)).toEqual([kind]);
});
