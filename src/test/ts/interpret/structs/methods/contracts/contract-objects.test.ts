import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../../guards.ts";
import { outcomeOf } from "../../../../outcome.ts";

const LIST = `
fn SizedList<copy T, L : USize>(default : T) => {
  fn plusUSize(a : USize, b : USize) : USize => { if (a <= USize::MAX - b) { return a + b; } 0USize }
  let mut array = [default; L];
  let mut count = 0USize;

  fn set(&mut this, index : USize, element : T) : Bool => {
    if (index >= array.length) return false;
    array[index] = element;
    count = if (index >= count) plusUSize(index, 1) else count;
    true
  }

  out fn add(&mut this, element : T) : Bool => set(count, element);
  out fn size() => count;
  this
}

contract List<T> {
  fn add(&mut this, element : T) : Bool;
  fn size() : USize;
}

type SizedList<copy T, L : USize> satisfies List<T>;

fn addMembers(list : &mut List<I32>) => {
  list.add(3);
  list.add(4);
}
`;

const NEW = "let mut concreteList = SizedList<I32, 3>(0);";

const CELL = `
contract Cell { fn get() : I32; fn put(&mut this, value : I32) : Bool; }
fn Box() => {
  let mut held = 0I32;
  out fn get() => held;
  out fn put(&mut this, value : I32) : Bool => { held = value; true }
  this
}
type Box satisfies Cell;
`;

const POKE = `contract Poke { fn poke() : I32; }`;

test.each<[string, number]>([
  [`${LIST} ${NEW} let mut object = List<I32>(&mut concreteList); addMembers(&mut object); if (object.size() == 2USize) 1 else 0`, 1],
  [`${LIST} let mut lists = [SizedList<I32, 3>(0), SizedList<I32, 3>(0)]; let mut object = List<I32>(&mut (lists[0])); addMembers(&mut object); if (object.size() == 2USize) 1 else 0`, 1],
  // The owner is usable again once the object is gone.
  [`${LIST} ${NEW} { let mut object = List<I32>(&mut concreteList); addMembers(&mut object); } if (concreteList.size() == 2USize) 1 else 0`, 1],
  // An object made from & calls the methods that do not change the struct.
  [`${LIST} ${NEW} let object = List<I32>(&concreteList); if (object.size() == 0USize) 1 else 0`, 1],
  // mut List<I32> keeps the object writable when it is returned or stored.
  [`${CELL} fn view(box : &mut Box) : mut Cell => Cell(box); let mut box = Box(); let mut cell = view(&mut box); cell.put(3); cell.get()`, 3],
  [`${CELL} struct Holder { cell : mut Cell } let mut box = Box(); let holder = Holder { cell : Cell(&mut box) }; let mut cell = holder.cell; cell.put(5); cell.get()`, 5],
  // One parameter takes objects of different types, and each call runs that type's method.
  [`${CELL} fn Seven() => { out fn get() => 7I32; out fn put(&mut this, value : I32) : Bool => false; this } type Seven satisfies Cell;
    fn read(cell : &Cell) : I32 => cell.get(); let box = Box(); let seven = Seven(); let a = Cell(&box); let b = Cell(&seven); plusI32(read(&a), read(&b))`, 7],
  // (reviewer-provided)
  [`${CELL} fn H() => { out fn wrap(c : &Box) : Cell => Cell(c); this } let b = Box(); let h = H(); let o = h.wrap(&b); o.get()`, 0],
  [`${CELL} fn H() => { out fn wrap(c : &mut Box) : mut Cell => Cell(c); this } let mut b = Box(); let h = H(); let mut o = h.wrap(&mut b); o.put(2); b.get()`, 2],
  [`${CELL} fn f<L : Cell>(l : &L) : I32 => l.get(); let b = Box(); let o = Cell(&b); f(o)`, 0],
  [`contract G<T> { fn g() : T; } fn A() => { out fn g() => 3I32; this } type A satisfies G<I32>; fn f<T>(o : G<T>) : T => o.g(); let a = A(); f(G<I32>(&a))`, 3],
])("interpretTuff(%#) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${LIST} ${NEW} let mut object = List<I32>(&concreteList); object.add(1); object.size()`, InterpretTuffReason.ImmutableAssignment, "reaches its List<I32> contract object through &"],
  [`${LIST} ${NEW} let mut object = List<I32>(&concreteList); addMembers(&mut object); 0`, InterpretTuffReason.TypeMismatch, "&mut read-only List<I32>"],
  [`${CELL} let mut box = Box(); let cell : Cell = Cell(&mut box); cell.put(1); 0`, InterpretTuffReason.ImmutableAssignment, "through &"],
  [`${LIST} ${NEW} let object = List<I32>(concreteList); object.size()`, InterpretTuffReason.TypeMismatch, "where a reference is required"],
  [`${LIST} ${NEW} let object = List<I32>(&concreteList); let copy = *object; 0`, InterpretTuffReason.TypeMismatch, "reads through a List<I32> contract object"],
  [`${LIST} fn Other() => { out fn size() => 1USize; this } let other = Other(); let object = List<I32>(&other); 0`, InterpretTuffReason.TypeMismatch, "does not satisfy List<I32>"],
  [`${LIST} ${NEW} let mut object = List<I32>(&mut concreteList); concreteList.add(1); if (object.size() == 0USize) 1 else 0`, InterpretTuffReason.ReferenceMisuse, "while object borrows it"],
  [`${LIST} fn make() : List<I32> => { let list = SizedList<I32, 3>(0); List<I32>(&list) } if (make().size() == 0USize) 1 else 0`, InterpretTuffReason.ReferenceMisuse, "goes out of scope first"],
  // A method without &mut this sees a &mut that the struct stores as &, so an object made from & changes nothing.
  [`contract Poke { fn poke() : I32; } let mut target = 0I32; fn Holder() => { let held = &mut target; out fn poke() : I32 => { *held = 1; 0I32 } this } type Holder satisfies Poke; 0`, InterpretTuffReason.ImmutableAssignment, "shared reference"],
  // (reviewer-provided)
  [`${CELL} ${POKE} struct W { c : mut Cell } fn H(w : W) => { out fn poke() : I32 => { w.c.put(1); 0I32 }; this } type H satisfies Poke; let mut b = Box(); let h = H(W { c : Cell(&mut b) }); let o = Poke(&h); o.poke(); b.get()`, InterpretTuffReason.ImmutableAssignment, "shared"],
  [`${POKE} struct W { r : &mut I32 } fn H(w : W) => { out fn poke() : I32 => { let p = w.r; *p = 1; 0I32 }; this } type H satisfies Poke; let mut t = 0I32; let h = H(W { r : &mut t }); let o = Poke(&h); o.poke(); t`, InterpretTuffReason.ImmutableAssignment, "shared"],
  [`${POKE} struct V { r : &mut I32 } let mut t = 0I32; let mut v = V { r : &mut t }; fn H(w : &V) => { out fn poke() : I32 => { *w.r = 1; 0I32 }; this } type H satisfies Poke; let h = H(&v); let o = Poke(&h); o.poke(); t`, InterpretTuffReason.ImmutableAssignment, "shared"],
  [`struct W { r : &mut I32 } fn H(w : W) => { out fn get() => w; this } let mut t = 0I32; let h = H(W { r : &mut t }); let w = h.get(); *w.r = 1; t`, InterpretTuffReason.ImmutableAssignment, "shared"],
  [`fn S(r : &I32) => { let mut held = r; out fn put(&mut this, x : &I32) : Void => { held = x; } out fn get() : I32 => *held; this } let a = 1I32; let mut s = S(&a); { let local = 5I32; s.put(&local); } s.get()`, InterpretTuffReason.ReferenceMisuse, "goes out of scope first"],
  [`fn H(w : [&I32; 1]) => { out fn take() => w; this } let x = { let b = 1I32; let h = H([&b]); h.take() }; *x[0]`, InterpretTuffReason.ReferenceMisuse, "goes out of scope first"],
])("interpretTuff(%#) is a %s", (input, reason, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});
