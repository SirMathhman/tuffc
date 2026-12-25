import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

const SETUP = "let mut c = 0; struct W { f : I32 } fn drop(W.this) => { c = c + 1; }\nfn g(a : W, b : I32) : I32 => b;\n";

test.each<[string, number]>([
  [SETUP + "fn h() : I32 => { let w = W { f : 1 }; g(w, { return 3; 0 }) };\nh();\nc", 1],
  [SETUP + "fn h() : I32 => { let w = W { f : 1 }; g(w, 2) };\nh();\nc", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});
