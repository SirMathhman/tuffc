import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["namespace Foo { out fn get() => 100; } Foo::get()", 100],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});
