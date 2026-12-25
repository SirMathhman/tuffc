import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { outcomeOf } from "../../outcome.ts";

// A nested fn cannot see the type parameter of the generic body around it, so a let in it may not name that parameter.
test.each<string>([
  "fn outer<T : Int>(v : T) : I32 => { fn inner(x : I32) : I32 => { let y : T = v; 1I32 } inner(1I32) }; outer(1I32)",
  "fn outer<T : Int>(v : T) : I32 => { fn inner(x : I32) : I32 => { let y : T = x; 1I32 } inner(1I32) }; outer(1I32)",
  "fn outer<T : Int>(v : T) : I32 => { fn mid(x : I32) : I32 => { fn inner(z : I32) : I32 => { let y : T = v; 1I32 } inner(x) } mid(1I32) }; outer(1I32)",
])("a let in a nested fn that names an enclosing type parameter is refused by the checker, so %s is refused", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, file: "src/main/ts/core/semantics/checking/check.ts" } });
});

test.each<[string, number]>([
  // The nested fn declares its own type parameter, which shadows nothing.
  ["fn outer<T : Int>(v : T) : I32 => { fn inner<U : Int>(x : U) : I32 => { let y : U = x; 1I32 } inner(1I32) }; outer(1I32)", 1],
  // A let in the generic body itself, and in a closure of it, may name the parameter.
  ["fn outer<T : Int>(v : T) : T => { let y : T = v; y }; outer(1I32)", 1],
  ["fn outer<T : Int>(v : T) : I32 => { let f = (x : I32) => { let y : T = v; 1I32 }; f(1I32) }; outer(1I32)", 1],
])("a let that may name a type parameter is accepted, so %s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
});
