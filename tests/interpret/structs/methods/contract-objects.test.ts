import { expect, test } from "bun:test";
import { interpretTuff } from "../../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../../src/diagnostics/result.ts";

const LIST = `
fn SizedList<copy T, L : USize>(default : T) => {
  let mut array = [default; L];
  let mut count = 0USize;

  fn set(&mut this, index : USize, element : T) : Bool => {
    if (index >= array.length) return false;
    array[index] = element;
    count = if (index >= count) index + 1 else count;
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

test.each<[string, number]>([
  [`${LIST} ${NEW} let mut object = List<I32>(&mut concreteList); addMembers(&mut object); object.size()`, 2],
  [`${LIST} let mut lists = [SizedList<I32, 3>(0), SizedList<I32, 3>(0)]; let mut object = List<I32>(&mut (lists[0])); addMembers(&mut object); object.size()`, 2],
  // The owner is usable again once the object is gone.
  [`${LIST} ${NEW} { let mut object = List<I32>(&mut concreteList); addMembers(&mut object); } concreteList.size()`, 2],
  // An object made from & calls the methods that do not change the struct.
  [`${LIST} ${NEW} let object = List<I32>(&concreteList); object.size()`, 0],
  // mut List<I32> keeps the object writable when it is returned or stored.
  [`${CELL} fn view(box : &mut Box) : mut Cell => Cell(box); let mut box = Box(); let mut cell = view(&mut box); cell.put(3); cell.get()`, 3],
  [`${CELL} struct Holder { cell : mut Cell } let mut box = Box(); let holder = Holder { cell : Cell(&mut box) }; let mut cell = holder.cell; cell.put(5); cell.get()`, 5],
  // One parameter takes objects of different types, and each call runs that type's method.
  [`${CELL} fn Seven() => { out fn get() => 7I32; out fn put(&mut this, value : I32) : Bool => false; this } type Seven satisfies Cell;
    fn read(cell : &Cell) : I32 => cell.get(); let box = Box(); let seven = Seven(); let a = Cell(&box); let b = Cell(&seven); read(&a) + read(&b)`, 7],
])("interpretTuff(%#) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  [`${LIST} ${NEW} let mut object = List<I32>(&concreteList); object.add(1); object.size()`, InterpretTuffReason.ImmutableAssignment, "reaches its List<I32> contract object through &"],
  [`${LIST} ${NEW} let mut object = List<I32>(&concreteList); addMembers(&mut object); 0`, InterpretTuffReason.TypeMismatch, "&mut read-only List<I32>"],
  [`${CELL} let mut box = Box(); let cell : Cell = Cell(&mut box); cell.put(1); 0`, InterpretTuffReason.ImmutableAssignment, "through &"],
  [`${LIST} ${NEW} let object = List<I32>(concreteList); object.size()`, InterpretTuffReason.TypeMismatch, "where a reference is required"],
  [`${LIST} ${NEW} let object = List<I32>(&concreteList); let copy = *object; 0`, InterpretTuffReason.TypeMismatch, "reads through a List<I32> contract object"],
  [`${LIST} fn Other() => { out fn size() => 1USize; this } let other = Other(); let object = List<I32>(&other); 0`, InterpretTuffReason.TypeMismatch, "does not satisfy List<I32>"],
  [`${LIST} ${NEW} let mut object = List<I32>(&mut concreteList); concreteList.add(1); object.size()`, InterpretTuffReason.ReferenceMisuse, "while object borrows it"],
  [`${LIST} fn make() : List<I32> => { let list = SizedList<I32, 3>(0); List<I32>(&list) } make().size()`, InterpretTuffReason.ReferenceMisuse, "goes out of scope first"],
  // A method without &mut this sees a &mut that the struct stores as &, so an object made from & changes nothing.
  [`contract Poke { fn poke() : I32; } let mut target = 0I32; fn Holder() => { let held = &mut target; out fn poke() : I32 => { *held = 1; 0I32 } this } type Holder satisfies Poke; 0`, InterpretTuffReason.ImmutableAssignment, "shared reference"],
])("interpretTuff(%#) is a %s", (input, reason, cause) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});
