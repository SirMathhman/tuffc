import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";

test.each<[string, number]>([
  ["10I32 / 2I32", 5],
  ["fn f(x : I32, y : I32 != 0) : I32 => x / y; f(10I32, 2I32)", 5],
  ["let y : I32 != 0 = 2I32; 10I32 / y", 5],
  ["let y : I32 = 2I32; if (y != 0I32) 10I32 / y else 0I32", 5],
  ["fn f(x : U8, y : U8 > 0) : U8 => x / y; f(10U8, 2U8)", 5],
])("the divisor is proven, so %s gives %p", (source, value) => {
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value });
});

test.each<string>([
  // A literal 0 is never proven.
  "let x = 10I32; x / 0I32",
  // A name with no refinement is not proven, even when it holds a non-zero value.
  "fn f(x : I32, y : I32) : I32 => x / y; f(1I32, 2I32)",
  // The else-branch of y != 0 says y is 0.
  "let y : I32 = 2I32; if (y == 0I32) 10I32 / y else 0I32",
  // A mut name takes no narrowing, since an assignment could change it again.
  "let mut y : I32 = 2I32; if (y != 0I32) 10I32 / y else 0I32",
  // An expression is not proven, even when it is non-zero at run time.
  "let y = 2I32; 10I32 / (y - 1I32)",
])("the divisor is not proven, so %s is refused", (source) => {
  expect(interpretAndCompileTuff(source)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.DivisionByZero } });
});
