import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const WRAPPER = "struct Wrapper { field : I32 } let mut amount = 0; fn drop(Wrapper.this) : Void => { amount = amount + Wrapper.this.field; }; ";

test.each<[string, number]>([
  [WRAPPER + "let wrapper = Wrapper { field : 100 }; amount", 100],
  [WRAPPER + "let wrapper = Wrapper { field : 100 }; let other = wrapper; amount", 100],
  [WRAPPER + "let wrapper = Wrapper { field : 100 }; amount = 5; wrapper.field; amount", 105],
  [WRAPPER + "fn take(Wrapper.this) : I32 => Wrapper.this.field; let wrapper = Wrapper { field : 100 }; let v = wrapper.take(); amount", 100],
  [WRAPPER + "fn take(Wrapper.this) : I32 => Wrapper.this.field; let wrapper = Wrapper { field : 100 }; let v = take(wrapper); amount", 100],
])("interpretTuff(%p) is ok with %p (drop of a struct value)", (input, value) => {
  expect(interpretTuff(input)).toEqual(ok(value));
});
