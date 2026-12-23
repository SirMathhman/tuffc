import { expect, test } from "bun:test";
import { frontEnd } from "../../../main/ts/interpret/front-end.ts";
import { emitProgram } from "../../../main/ts/compile/js/emit.ts";

/** The compiled JavaScript of a program that the checker accepts. */
function compiled(source: string): string {
  const types = new Map();
  const tree = frontEnd(source, [], undefined, types);
  if (!tree.ok) throw new Error(`the checker refused ${source}`);

  const body = emitProgram(tree.value, types);
  if (!body.ok) throw new Error(`the compiler refused ${source}`);

  return body.value;
}

// A match whose cases cover every value, and an array let of a known length, cannot fall through, so no guard is written.
test("the compiled code of a match that covers every value has no fall-through guard", () => {
  expect(compiled("fn f(v : I32) : I32 => { match (v) { case 1 => 1I32; case _ => 2I32; } }; f(1I32)")).not.toContain("$.unmatched()");
});

test("the compiled code of an array let of a known length has no guard", () => {
  expect(compiled("let [u, v, w] = [1I32, 2I32, 3I32]; u")).not.toContain("$.unmatched()");
});
