import { expect, test } from "bun:test";
import { ValueKind, compatibleKinds } from "../../../../../main/ts/core/semantics/types/base/kinds.ts";

// No program reaches an empty union, since a type parameter has none. The fit must still refuse it,
// so a missing member could not pass as a value of any union.
test("an empty union value fits no union target", () => {
  expect(compatibleKinds({ members: [ValueKind.U8, ValueKind.Boolean] }, { members: [] })).toBe(false);
});
