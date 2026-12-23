import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";

test.each<[string, number]>([
  ["fn f(a : U8, b : U8) : U8 => { if (a <= U8::MAX - b) { return a + b; } 0U8 } f(1U8, 2U8)", 3],
  ["fn f(a : I16, b : I16) : I16 => { if (b >= 0I16 && a <= I16::MAX - b) { return a + b; } 0I16 } f(1I16, 2I16)", 3],
])("each sized integer type takes the proof, so %s gives %p", (source, value) => {
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value });
});

test.each<string>([
  "fn f(a : U8, b : U8) : U8 => a + b; f(1U8, 2U8)",
  "fn f(a : USize) : USize => a + 1; f(1USize)",
  "255U8 + 1U8",
])("no sized integer type is added unproven, so %s is refused", (source) => {
  expect(interpretAndCompileTuff(source)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});

/** A call of an I32 addition of a and b, run inside the given condition. */
function guarded(condition: string, a: string, b: string): string {
  return `fn f(a : I32, b : I32) : I32 => { if (${condition}) { return a + b; } 0I32 } f(${a}, ${b})`;
}

const BOTH = "(b >= 0I32 && a <= I32::MAX - b) || (b <= 0I32 && a >= I32::MIN - b)";

test.each<[string, number]>([
  [guarded("b >= 0I32 && a <= I32::MAX - b", "1I32", "2I32"), 3],
  [guarded("b <= 0I32 && a >= I32::MIN - b", "1I32", "0I32"), 1],
  // The comparison may be written with its sides swapped.
  [guarded("b >= 0I32 && I32::MAX - b >= a", "1I32", "2I32"), 3],
  // The names may be added in either order.
  ["fn f(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return b + a; } 0I32 } f(1I32, 2I32)", 3],
  // An early return narrows the rest of the statements.
  ["fn f(a : I32, b : I32) : I32 => { if (b < 0I32 || a > I32::MAX - b) { return 0I32; } a + b } f(1I32, 2I32)", 3],
  // Ranges of the operands prove the sum without a condition on the pair.
  ["fn f(a : I32 < 100, b : I32 < 100) : I32 => { if (a >= 0I32 && b >= 0I32) { return a + b; } 0I32 } f(1I32, 2I32)", 3],
  ["fn f(a : I32) : I32 => { if (a < I32::MAX && a >= 0I32) { return a + 1; } 0I32 } f(1I32)", 2],
  ["1I32 + 2I32 + 3I32", 6],
])("the sum is proven, so %s gives %p", (source, value) => {
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value });
});

test.each<string>([
  "fn f(a : I32, b : I32) : I32 => a + b; f(1I32, 2I32)",
  "I32::MAX + 1I32",
  "I32::MIN + (0I32 - 1I32)",
  // Only one side of the range is proven.
  guarded("b >= 0I32", "1I32", "2I32"),
  guarded("a <= I32::MAX - b", "1I32", "2I32"),
  // The else-branch of the condition says the opposite.
  "fn f(a : I32, b : I32) : I32 => { if (b >= 0I32 && a > I32::MAX - b) { return a + b; } 0I32 } f(1I32, 2I32)",
  // A mut name takes no narrowing, since an assignment could change it again.
  "fn f(b : I32) : I32 => { let mut a = 1I32; if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } 0I32 } f(2I32)",
  // A new declaration of either name drops what was told of the pair.
  `fn f(a : I32, b : I32) : I32 => { if (${BOTH}) { let b = I32::MAX; return a + b; } 0I32 } f(1I32, 2I32)`,
  `fn f(a : I32, b : I32) : I32 => { if (${BOTH}) { let a = I32::MAX; return a + b; } 0I32 } f(1I32, 2I32)`,
])("the sum is not proven, so %s is refused", (source) => {
  expect(interpretAndCompileTuff(source)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});

test.each<[string, number]>([
  ["let x = 5U8; x + 1", 6],
  ["let x = 5I32; x + 1", 6],
  ["let x : I32 = 5; let y = x + 1I32; y + x", 11],
])("a name that is not mut keeps the value of its initializer, so %s gives %p", (source, value) => {
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value });
});

test.each<string>([
  // A mut name may be assigned again.
  "let mut x = 5I32; x + 1I32",
  "let x = I32::MAX; x + 1I32",
  "let x = 5I32; { let mut x = 1I32; x + 1I32 }",
])("the value is not known to fit, so %s is refused", (source) => {
  expect(interpretAndCompileTuff(source)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});
