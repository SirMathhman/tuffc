import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";

test.each<[string, string[], number]>([
  [`args.length`, ["hello"], 1],
  [`args.length`, [], 0],
  [`args[0].length`, ["hello", "é"], 5],
  // Length counts UTF-8 bytes.
  [`args[1].length`, ["hello", "é"], 2],
  [`if (args[0] == "hi") 1 else 0`, ["hi"], 1],
  [`fn count(a : &[&Str]) : USize => a.length; count(args)`, ["a", "b", "c"], 3],
])("%s with args %p is %p", (source, args, value) => {
  expect(interpretAndCompileTuff(source, {}, args)).toEqual(ok(value));
});

test.each<[string]>([["new"], ["a-b"], ["c=(globalThis.ARGS_PWN=1)"]])("a host named %p never becomes JavaScript source", (name) => {
  expect(interpretAndCompileTuff("1", { [name]: () => 1 })).toEqual(ok(1));
  expect("ARGS_PWN" in globalThis).toBe(false);
});

test.each<[string[]]>([[Array<string>(64).fill("a")], [["a".repeat(1024)]], [["é".repeat(512)]]])("arguments at a limit pass", (args) => {
  expect(interpretAndCompileTuff("1", {}, args)).toEqual(ok(1));
});

test.each<[string[], string]>([
  [Array<string>(65).fill("a"), "65 arguments"],
  [["a".repeat(1025)], "1025 bytes"],
  [["é".repeat(512), "a"], "1025 bytes"],
])("arguments over a limit are too large", (args, cause) => {
  expect(interpretAndCompileTuff("1", {}, args)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooLarge, cause: expect.stringContaining(cause) } });
});

test("indexing args with no arguments says the array is empty", () => {
  expect(interpretAndCompileTuff("args[0].length")).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.IndexOutOfRange, fix: expect.stringContaining("the array is empty") } });
});
