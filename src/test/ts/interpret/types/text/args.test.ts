import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, string[], number]>([
  [`if (args.length == 1USize) 1 else 0`, ["hello"], 1],
  [`if (args.length == 0USize) 1 else 0`, [], 1],
  [`if (args.length > 0USize && args[0].length == 5USize) 1 else 0`, ["hello", "é"], 1],
  // Length counts UTF-8 bytes.
  [`if (args.length > 1USize && args[1].length == 2USize) 1 else 0`, ["hello", "é"], 1],
  [`if (args.length > 0USize && args[0] == "hi") 1 else 0`, ["hi"], 1],
  [`fn count(a : &[&Str]) : USize => a.length; if (count(args) == 3USize) 1 else 0`, ["a", "b", "c"], 1],
])("%s with args %p is %p", (source, args, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source, {}, args))).toEqual({ ok: true, value: value });
});

test.each<[string]>([["new"], ["a-b"], ["c=(globalThis.ARGS_PWN=1)"]])("a host named %p never becomes JavaScript source", (name) => {
  expect(outcomeOf(interpretAndCompileTuff("1", { [name]: () => 1 }))).toEqual({ ok: true, value: 1 });
  expect("ARGS_PWN" in globalThis).toBe(false);
});

test.each<[string[]]>([[Array<string>(64).fill("a")], [["a".repeat(1024)]], [["é".repeat(512)]]])("arguments at a limit pass", (args) => {
  expect(outcomeOf(interpretAndCompileTuff("1", {}, args))).toEqual({ ok: true, value: 1 });
});

test.each<[string[], string]>([
  [Array<string>(65).fill("a"), "65 arguments"],
  [["a".repeat(1025)], "1025 bytes"],
  [["é".repeat(512), "a"], "1025 bytes"],
])("arguments over a limit are too large", (args, cause) => {
  expect(outcomeOf(interpretAndCompileTuff("1", {}, args))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooLarge, cause: expect.stringContaining(cause) } });
});

test("indexing args without testing their length is refused before the run", () => {
  expect(outcomeOf(interpretAndCompileTuff("if (args[0].length == 0USize) 1 else 0"))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.IndexOutOfRange, fix: expect.stringContaining("test its length first") } });
});
