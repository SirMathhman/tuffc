import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, InterpretTuffReason, string]>([
  ["let n = 1; namespace Foo { let x = 1; } n", InterpretTuffReason.MalformedExpression, "is required in a namespace"],
  ["namespace Foo { fn a() : I32 => 1; } Foo::a()", InterpretTuffReason.MalformedExpression, "is not an out member of a namespace"],
  ["namespace A { namespace B { out fn g() => 1; } } A::B::g()", InterpretTuffReason.MalformedExpression, "is not an out member of a namespace"],
  ["{ namespace Foo { out fn get() => 1; } 0 } + Foo::get()", InterpretTuffReason.MalformedExpression, "is not an out member of a namespace"],
  ["namespace A { namespace B { out module M { out let x = 2; } } } A::B::M.x", InterpretTuffReason.MalformedExpression, "is not an out member of a namespace"],
  ["namespace Foo { out fn get() => 1; } namespace Foo { out fn get() => 2; } Foo::get()", InterpretTuffReason.MalformedExpression, "is already declared"],
  ["let x = 1I32; let r = &x; namespace Foo { out fn w() : Void => { x = 2I32; }; } Foo::w(); *r", InterpretTuffReason.ImmutableAssignment, "was declared without mut"],
  ["let x = 1I32; let r = &x; namespace A { out namespace B { out fn w() : Void => { x = 2I32; }; } } A::B::w(); *r", InterpretTuffReason.ImmutableAssignment, "was declared without mut"],
  ["namespace A { out struct P { x : I32 } } namespace B { out struct P { x : I32 } } let p : A::P = B::P { x : 1 }; p.x", InterpretTuffReason.TypeMismatch, "a struct B::P, but the annotation says a struct A::P"],
  ["namespace Foo { out fn get() => 1; } Foo", InterpretTuffReason.UnknownIdentifier, "no binding named \"Foo\""],
  ["let x = 1I32; namespace Foo { out fn r() => &x; } 1", InterpretTuffReason.TypeMismatch, "cannot return one either"],
  ["struct P { x : I32 } namespace Foo { out fn f(&P.this) => 1; } 1", InterpretTuffReason.MalformedExpression, "the out fn \"f\" at line 1, column 45"],
  ["namespace Foo { out fn make() => { out let x = 1U8; out fn g() => x; this }; } 1", InterpretTuffReason.MalformedExpression, "in an exported fn of a namespace"],
  ["namespace A { out module M { out let x = 2; } } let y = A::M; 1", InterpretTuffReason.MalformedExpression, "is a module"],
  ["namespace A { out fn M() => 1; out module M { out let x = 2; } } A::M() + A::M.x", InterpretTuffReason.MalformedExpression, "is named as a fn of this namespace"],
  ["namespace A { out module M { out let x = 2; } out fn M() => 1; } A::M() + A::M.x", InterpretTuffReason.MalformedExpression, "is named as a module"],
  ["namespace A { out module M { out let x = 2; out fn get() => x; this } } let g : &() => I32 = () => { A::M.get(); 0 }; 1", InterpretTuffReason.TypeMismatch, ""],
])("interpretTuff(%p) fails with %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, string]>([
  ["namespace Foo { out fn a() => 1; } Foo.a()", "Foo::member(...)"],
  ["namespace Foo { out fn a() => 1; } Foo", "Foo::member(...)"],
  ["namespace Foo { out fn a() => 1; } Foo::a + 0", "call it, such as Foo::a(...)"],
  ["namespace Foo { out fn make() => { out let x = 1U8; out fn g() => x; this }; } 1", "such as fn mk() => { out fn g() => 1; this };"],
])("interpretTuff(%p) suggests %p in its fix", (input, fix) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.fix).toContain(fix);
});
