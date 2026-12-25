import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["namespace Foo { out fn get() => 100; } Foo::get()", 100],
  ["namespace Foo { fn a() : I32 => 1; out fn b() => a(); } Foo::b()", 1],
  ["namespace A { out namespace B { out fn g() => 1; } out fn h() => B::g(); } A::B::g() + A::h()", 2],
  ["namespace Foo { out struct P { x : I32 } } let p : Foo::P = Foo::P { x : 1 }; p.x", 1],
  ["namespace Foo { out type Id = U8; } let id : Foo::Id = 1U8; id", 1],
  ["namespace Foo { out struct P<T> { x : T } } Foo::P<I32> { x : 1 }.x", 1],
  ["namespace Foo { out struct P<T> { x : T } } let p : Foo::P<I32> = Foo::P<I32> { x : 1 }; p.x", 1],
  ["namespace Foo { out struct P { x : I32 } } let p = Foo::P { x : 1 }; let r = match (p) { case Foo::P { x } => x; }; r", 1],
  ["namespace Foo { out struct P { x : I32 } } let p = Foo::P { x : 1 }; if (p is Foo::P { x }) x else 0I32", 1],
  ["let mut n = 1; namespace Foo { out fn bump() : Void => { n += 1; }; } Foo::bump(); n", 2],
  ["namespace Foo { out fn a() => 1; } let Foo = 2; Foo + Foo::a()", 3],
  ["namespace Foo { fn mk() => { out let x = 1U8; out fn g() => x; this }; out fn make() => mk(); } Foo::make().g()", 1],
  ["namespace A { out namespace B { out module M { out let x = 2; out fn get() => x; } } } A::B::M.get()", 2],
  ["namespace A { out namespace B { out module M { out let x = 2; } } } A::B::M.x", 2],
  ["namespace A { out namespace B { out module M { out let mut n = 0; out fn bump() : Void => { n += 1; }; this } } } A::B::M.bump(); A::B::M.bump(); A::B::M.n", 2],
  ["namespace A { out namespace B { module M { out let x = 2; out fn get() => x; } out fn g() => M.get(); } } A::B::g()", 2],
  ["namespace A { out module M { out let mut n = 0; this } } A::M.n = 5; A::M.n", 5],
  ["namespace A { out module M { out let mut a = [1, 2]; this } } A::M.a[0] = 5; A::M.a[0]", 5],
  ["namespace A { out fn M() => 1; } A::M() + 0", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});
