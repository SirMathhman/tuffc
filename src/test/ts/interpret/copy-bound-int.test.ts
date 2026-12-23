import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../main/ts/core/diagnostics/result.ts";

test.each<[string, number]>([
  // A parameter bounded by Int is a copy type, so a copy parameter accepts it.
  ["fn d<copy T>(a : T) : T => a; fn g<U : Int>(u : U) : U => d(u); g(1)", 1],
  // A comment runs from // to the end of its line, wherever the // is.
  ["1 // trailing", 1],
])("interpretTuff(%p) returns %p (comments and copy bounds)", (input, value) => {
  expect(interpretAndCompileTuff(input)).toEqual(ok(value));
});

test("a namespace named in a comment does not change the fix for an unknown name", () => {
  expect(interpretAndCompileTuff("// namespace q\nq")).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.UnknownIdentifier, fix: expect.not.stringContaining("member") } });
});
