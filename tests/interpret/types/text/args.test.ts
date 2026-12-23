import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../src/interpret/interpret-tuff.ts";
import { ok } from "../../../../src/diagnostics/result.ts";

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
