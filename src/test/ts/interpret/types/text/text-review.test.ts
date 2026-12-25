import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { textValue } from "../../../../../main/ts/core/semantics/arrays/text.ts";
import { ExprKind, type TextExpr } from "../../../../../main/ts/core/syntax/base/ast.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

// The programs of an architecture review.
const B = "struct B { id : I32 } let mut n = 0; fn drop(B.this) : Void => { n += 1; }; fn one() : B => B { id : 1 }; ";

test.each<[string, number]>([
  // A temporary ends also when its index leaves the fn.
  [`${B}fn f() : I32 => { let w = [one(), { return 1I32; one() }][0].id; 0I32 }; f(); n`, 1],
  [`${B}fn f() : I32 => { let w = [[one(), { return 1I32; one() }]][0][0].id; 0I32 }; f(); n`, 1],
  // A yield leaves only its block, so the index is read and the temporary ends once.
  [`${B}{ let w = [one(), { yield one(); one() }][0].id; } n`, 2],
  [`${B}{ let w = [[one(), { yield one(); one() }]][0][0].id; } n`, 2],
  // The text mark is kept by a length argument, a slice of a slice, and a struct of a fn.
  [`fn n<L : USize>(s : &Str[L]) : Bool => s == "hi"; n<2>("hi")`, 1],
  [`let s = "hello"; let t = &s[1..4]; let u = &t[1..]; u == "ll"`, 1],
  [`fn P(s : &Str) => { out let name = s; this } let p = P("bob"); p.name == "bob"`, 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  // The drop of the abandoned temporary writes n, which is borrowed.
  [`${B}fn f() : I32 => { let w = [one(), one()][0].id; 0I32 }; let r = &n; f(); *r`, InterpretTuffReason.ReferenceMisuse],
  [`fn n<L : USize>(s : &Str[L]) : Bool => { let c : &[Char] = s; true }; n<2>("hi")`, InterpretTuffReason.TypeMismatch],
  [`let s = "hello"; let t = &s[1..4]; let u : &[Char] = &t[1..]; 1`, InterpretTuffReason.TypeMismatch],
  [`fn P(s : &Str) => { out let name = s; this } let p = P("bob"); let c : &[Char] = p.name; 1`, InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is rejected with %p", (input, reason) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok ? undefined : result.error.reason).toBe(reason);
});

test.each<[string, string, string]>([
  [`"a" < "b"`, "< is used with text, which only == and != take", "s[0] < t[0]"],
  [`"a" + "b"`, "+ is used with text, which only == and != take", "strings cannot be joined yet"],
  [`match ('a') { case 1 => 1; case _ => 2; }`, "a case is a number, but the value of match is a char", "case 'a'"],
])("interpretTuff(%p) explains itself", (input, cause, fix) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  const error = result.ok ? undefined : result.error;
  expect(error?.reason).toBe(InterpretTuffReason.TypeMismatch);
  expect(error?.cause).toBe(cause);
  expect(error?.fix).toContain(fix);
});

test("one literal is built once", () => {
  const literal: TextExpr = { kind: ExprKind.Text, bytes: [104n] };
  const first = textValue(literal);
  const second = textValue(literal);
  expect("target" in first && "target" in second && first.target === second.target).toBe(true);
});
