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

  fn capacity() : USize => array.length;

  fn set(&mut this, index : USize, element : T) : Bool => {
    if (index >= array.length) return false;

    array[index] = element;
    count = if (index >= count) plusUSize(index, 1)
            else count;

    true
  }

  out fn add(&mut this, element : T) : Bool =>
    set(count, element);

  out fn size() => count;

  this
}
`;

const CONTRACT = `
contract List<T> {
  fn add(&mut this, element : T) : Bool;
  fn size() : USize;
}

type SizedList<copy T, L : USize> satisfies List<T>;
`;

const ADD = `
fn addMembers<L : List<I32>>(list : &mut L) => {
  list.add(3);
  list.add(4);
}
`;

const NEW = "let mut list = SizedList<I32, 3>(0);";

test.each<[string, number]>([
  [`${LIST} ${CONTRACT} ${ADD} ${NEW} addMembers<SizedList<I32, 3>>(&mut list); if (list.size() == 2USize) 1 else 0`, 1],
  [`${LIST} ${CONTRACT} ${ADD} ${NEW} addMembers(&mut list); if (list.size() == 2USize) 1 else 0`, 1],
  // A full list takes no more elements.
  [`${LIST} ${NEW} list.add(1); list.add(2); list.add(3); list.add(4); if (list.size() == 3USize) 1 else 0`, 1],
])("interpretTuff(%#) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${LIST} contract P { fn size() : USize; } fn f<L : P>(l : &L) : USize => l.size(); let a = SizedList<I32, 3>(0); f(&a)`, InterpretTuffReason.TypeMismatch, "not a type that satisfies P"],
  [`${LIST} ${CONTRACT} ${ADD} let mut list = SizedList<U8, 3>(0U8); addMembers(&mut list); 1`, InterpretTuffReason.TypeMismatch, "not a type that satisfies List<I32>"],
  [`${LIST} contract P { fn pop() : Bool; } type SizedList<copy T, L : USize> satisfies P; 1`, InterpretTuffReason.TypeMismatch, "has no out fn \"pop\""],
  [`${LIST} contract P { fn size() : Bool; } type SizedList<copy T, L : USize> satisfies P; 1`, InterpretTuffReason.TypeMismatch, "returns USize"],
  [`${LIST} contract P { fn add(element : I32) : Bool; } type SizedList<copy T, L : USize> satisfies P; 1`, InterpretTuffReason.TypeMismatch, "changes the struct"],
  [`${LIST} ${CONTRACT} fn f<L : List<I32>>(l : &L) => { l.add(1); } 1`, InterpretTuffReason.ImmutableAssignment, "without mut"],
  [`${LIST} ${NEW} list.set(0USize, 1); 1`, InterpretTuffReason.UnknownIdentifier, "list.set"],
  [`${LIST} ${NEW} list.count`, InterpretTuffReason.TypeMismatch, "private field"],
])("interpretTuff(%#) is an error with reason %p", (input, reason, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});
