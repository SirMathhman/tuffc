import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { outcomeOf } from "../../../outcome.ts";

// A union narrowed by an is test keeps its name, its marks, and its declared type for a bare this.

test.each<string>([
  "let g : I32 | Bool = 5I32; fn P() => { if (g is Bool) { return 0I32; } this.g is I32; 1I32 } P()",
  "let g : I32 | Bool = 5I32; fn P() => { if (g is I32) { this.g; } 1I32 } P()",
])("%s is refused: an outer name is not a field of this", (source) => {
  const result = outcomeOf(interpretAndCompileTuff(source));
  expect(!result.ok && result.error.reason).toBe(InterpretTuffReason.UnknownIdentifier);
});

test("a yield of this keeps the declared type of a narrowed union field", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn P() => { out let u : I32 | Bool = 1I32; if (u is Bool) { yield this; } this } let p = P(); let b : Bool = p.u is I32; if (b) 1 else 0"))).toEqual({ ok: true, value: 1 });
});

test("a narrowed name shadowed by a let in a nested fn is not narrowed there", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn f(u : I32 | Bool) : I32 => { if (u is Bool) { return 0I32; } fn g() : I32 => { let mut u = 1I32; u = 2I32; u } g() } f(1I32)"))).toEqual({ ok: true, value: 2 });
});

test("a mut union is not narrowed after an early return", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn f() : I32 => { let mut u : I32 | Bool = 1I32; if (u is Bool) { return 0I32; } u = true; 1I32 } f()"))).toEqual({ ok: true, value: 1 });
  expect(outcomeOf(interpretAndCompileTuff("let mut u : I32 | Bool = 1I32; fn w() => { u = true; 0I32 } fn f() : I32 => { if (u is Bool) { return 0I32; } w(); 1I32 } f()"))).toEqual({ ok: true, value: 1 });
  const result = outcomeOf(interpretAndCompileTuff("fn f() : I32 => { let mut u : I32 | Bool = 1I32; if (u is Bool) { return 0I32; } let x : I32 = u; x } f()"));
  expect(!result.ok).toBe(true);
});

test("a call in a branch that narrows a name assigns it only when the callee writes the outer name", () => {
  const writes = outcomeOf(interpretAndCompileTuff("let mut u : I32 | Bool = 1I32; fn w() => { u = true; 0I32 } fn f() : I32 => { if (u is Bool) { w(); } 1I32 } f()"));
  expect(!writes.ok && writes.error.reason).toBe(InterpretTuffReason.ImmutableAssignment);
  expect(outcomeOf(interpretAndCompileTuff("let mut u : I32 | Bool = 1I32; fn w() => { let mut u = 1I32; u = 2I32; 0I32 } fn f() : I32 => { if (u is Bool) { w(); } 1I32 } f()"))).toEqual({ ok: true, value: 1 });
});

test.each<string>([
  // A this that can be the result of a fn gives only the out lets, whether it is yielded, a branch's value, or returned.
  "fn P() => { let a = 1I32; if (a > 0I32) { yield this; } this } P().a",
  "fn P() => { let a = 1I32; if (true) this else this } P().a",
])("%s is refused: a private field is not in the result", (source) => {
  const result = outcomeOf(interpretAndCompileTuff(source));
  expect(!result.ok && result.error.reason).toBe(InterpretTuffReason.TypeMismatch);
});

test("a this kept as a local value keeps every field", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn P() => { let a = 1I32; let s = this; s.a } P()"))).toEqual({ ok: true, value: 1 });
});
