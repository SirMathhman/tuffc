import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  [`if ("hi".length == 2USize) 1 else 0`, 1],
  [`if ("".length == 0USize) 1 else 0`, 1],
  // Length counts UTF-8 bytes.
  [`if ("é".length == 2USize) 1 else 0`, 1],
  [`"hi"[0] == 'h'`, 1],
  [`'a'`, 97],
  [`'a' < 'b'`, 1],
  [`if ("a\\n\\"b".length == 4USize) 1 else 0`, 1],
  [`if ("//x".length == 3USize) 1 else 0 // a comment`, 1],
  [`let s = "hi"; s == "hi"`, 1],
  [`"ab" != "abc"`, 1],
  [`let a : &Str[2] = "hi"; let b : &Str = a; if (b.length == 2USize) 1 else 0`, 1],
  [`fn f(s : &Str) => s.length; if (f("abc") == 3USize) 1 else 0`, 1],
  [`fn f() : &Str => "abc"; if (f().length == 3USize) 1 else 0`, 1],
  [`fn n<L : USize>(s : &Str[L]) : USize => s.length; if (n<2>("hi") == 2USize) 1 else 0`, 1],
  [`fn id<T>(x : T) : T => x; id("hi") == "hi"`, 1],
  [`let mut n = 0; for (c in "aba") { if (c == 'a') { n += 1; } } n`, 2],
  [`let s = "hello"; let t = &s[1..3]; t == "el"`, 1],
  [`let v = ["a", "bb"]; if (v[1].length == 2USize) 1 else 0`, 1],
  [`let mut s : &Str = "a"; s = "bbb"; if (s.length == 3USize) 1 else 0`, 1],
  [`struct P { name : &Str } let a = P { name : "x" }; let b = P { name : "x" }; a == b`, 1],
  [`fn P(s : &Str) => { out let name = s; this } let p = P("bob"); p.name == "bob"`, 1],
  [`let x = 'b'; match (x) { case 'a' => 1; case 'b' => 2; case _ => 3; }`, 2],
  [`let x = "hi"; x is &Str[2]`, 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  // A char is not a number, and text is not an array of chars.
  [`'a' + 'b'`, InterpretTuffReason.TypeMismatch],
  [`'a' == 97`, InterpretTuffReason.TypeMismatch],
  [`let n : U8 = 'a'; n`, InterpretTuffReason.TypeMismatch],
  [`let c : Char = 97; 1`, InterpretTuffReason.TypeMismatch],
  [`let c : &[Char] = "hi"; 1`, InterpretTuffReason.TypeMismatch],
  [`let a = ['h', 'i']; let t : &Str = &a; 1`, InterpretTuffReason.TypeMismatch],
  [`match ('a') { case 97 => 1; case _ => 2; }`, InterpretTuffReason.TypeMismatch],
  [`"a" == 1`, InterpretTuffReason.TypeMismatch],
  [`fn f(s : &Str[2]) => 1; f("abc")`, InterpretTuffReason.TypeMismatch],
  [`let c : Str = "hi"; 1`, InterpretTuffReason.MalformedExpression],
  [`'é'`, InterpretTuffReason.MalformedExpression],
  [`''`, InterpretTuffReason.MalformedExpression],
  [`"abc`, InterpretTuffReason.MalformedExpression],
  [`"\\q"`, InterpretTuffReason.MalformedExpression],
  [`"hi"[5]`, InterpretTuffReason.IndexOutOfRange],
])("interpretTuff(%p) is rejected with %p", (input, reason) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok ? undefined : result.error.reason).toBe(reason);
});
