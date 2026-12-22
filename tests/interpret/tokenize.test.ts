import { expect, test } from "bun:test";
import { tokenize, type Token } from "../../src/interpret/tokenize.ts";

test.each<[string, Token["kind"]]>([
  ["=", "equals"],
  [";", "semicolon"],
  ["(", "open-paren"],
  [")", "close-paren"],
  ["{", "open-brace"],
  ["}", "close-brace"],
])("the punctuation %p is tokenized as %p", (text, kind) => {
  const result = tokenize(text);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`expected ${text} to tokenize`);

  expect(result.value.map((token) => token.kind)).toEqual([kind]);
});
