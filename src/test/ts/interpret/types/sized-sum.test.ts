import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["fn f(a : U8, b : U8) : U8 => { if (a <= U8::MAX - b) { return a + b; } 0U8 } f(1U8, 2U8)", 3],
  ["fn f(a : I16, b : I16) : I16 => { if (b >= 0I16 && a <= I16::MAX - b) { return a + b; } 0I16 } f(1I16, 2I16)", 3],
])("each sized integer type takes the proof, so %s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
});

test.each<string>([
  "fn f(a : U8, b : U8) : U8 => a + b; f(1U8, 2U8)",
  "fn f(a : USize) : USize => a + 1; f(1USize)",
  "255U8 + 1U8",
])("no sized integer type is added unproven, so %s is refused", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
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
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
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
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});

test.each<[string, number]>([
  ["let x = 5U8; x + 1", 6],
  ["let x = 5I32; x + 1", 6],
  ["let x : I32 = 5; let y = x + 1I32; y + x", 11],
])("a name that is not mut keeps the value of its initializer, so %s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
});

test.each<string>([
  // A mut name may be assigned again.
  "let mut x = 5I32; x + 1I32",
  "let x = I32::MAX; x + 1I32",
  "let x = 5I32; { let mut x = 1I32; x + 1I32 }",
])("the value is not known to fit, so %s is refused", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});

// The reviewer asked for the cases below.
test.each<[string, number]>([
  // Each iteration binds the name again, with the range of that binding.
  ["let mut i = 0; let mut t = 0; while (i < 3) { let x = 5U8; let y = x + 1U8; if (y == 6U8) { t = t + 1; } i = i + 1; } t", 3],
  ["let x = 5U8; let f = () => x + 1U8; f()", 6],
  // A mut name takes += once a copy of it that is not mut is known to fit.
  ["let mut n = 0I32; let m = n; if (m < I32::MAX && m >= 0I32) { n = m; n = m + 1I32; } n", 1],
])("a known range holds where the name is bound, so %s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
});

test.each<string>([
  // A let in a nested block shadows the name that the condition told of.
  `fn f(a : I32, b : I32) : I32 => { if (${BOTH}) { { let a = I32::MAX; return a + b; } } 0I32 } f(1I32, 2I32)`,
  "fn f(a : I32, b : I32) : I32 => { if (a <= I32::MAX - b) { let a = 2I32; return a + b; } 0I32 } f(1I32, 2I32)",
  "let x = 5U8; { let x = 255U8; x + 1U8 }",
  "let x = 5U8; fn f(x : U8) : U8 => x + 1U8; f(x)",
  "let mut n = 0I32; n += 1I32; n",
  "let mut x = 5U8; while (x < 9U8) { x += 1U8; } x",
])("no range is known of the name added, so %s is refused", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});

test.each<[string, number]>([
  // A difference is proven by the bound on the subtracted name, and the result may be negative.
  ["fn f(a : I32, b : I32) : I32 => { if (b >= 0I32 && a >= I32::MIN + b) { return a - b; } 0I32 } f(1I32, 2I32)", -1],
  ["fn f(a : I32, b : I32) : I32 => { if (b <= 0I32 && a <= I32::MAX + b) { return a - b; } 0I32 } f(1I32, -2I32)", 3],
  ["let x = 5U8; x - 1U8", 4],
  // A product is proven by bounds on both names.
  ["fn f(a : I32, b : I32) : I32 => { if (a >= 0I32 && a < 10I32 && b >= 0I32 && b < 10I32) { return a * b; } 0I32 } f(3I32, 4I32)", 12],
  ["let x = 5U8; x * 3U8", 15],
  // A quotient is proven by a positive divisor.
  ["fn f(x : I32, y : I32 > 0) : I32 => x / y; f(10I32, 2I32)", 5],
  // Unary minus negates its operand, so a literal and a name both give a value.
  ["let x = 5I32; -x", -5],
])("the operator is proven, so %s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
});

test.each<string>([
  "fn f(a : I32, b : I32) : I32 => a - b; f(1I32, 2I32)",
  "let x = 5U8; x - 6U8",
  "fn f(a : I32, b : I32) : I32 => a * b; f(3I32, 4I32)",
  "fn f(a : I32, b : I32) : I32 => { if (a >= 0I32 && a < 10I32) { return a * b; } 0I32 } f(3I32, 4I32)",
  "I32::MIN / -1I32",
  "-I32::MIN",
])("the operator is not proven, so %s is refused as an overflow", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});

test.each<[string, number]>([
  // Unary minus binds to its one operand, so -a * b is (0 - a) * b.
  ["let a = 2I32; let b = 3I32; -a * b", -6],
  ["let a = 2I32; let b = 3I32; -(a * b)", -6],
  ["let x = 0U8; -x", 0],
  ["let x : U8 = 0U8; -x", 0],
  // The right operand of && is checked under the narrowing of its left operand.
  ["fn f(a : I32) : I32 => { if (a >= 1I32 && a - 1I32 >= 0I32) { a - 1I32 } else 0I32 } f(5I32)", 4],
  // A literal bound proves an operation, and so does the constant form of the same bound.
  ["fn f(a : I32) : I32 => { if (a >= 0I32 && a <= 2147483605I32) { a + 42I32 } else 0I32 } f(1I32)", 43],
  ["fn f(a : I32) : I32 => { if (a >= 0I32 && a <= I32::MAX - 42I32) { a + 42I32 } else 0I32 } f(1I32)", 43],
])("unary minus and the && narrowing, so %s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
});

test.each<string>([
  // -a * b is refused here because (0 - a) overflows, although 0 - (a * b) would be 0.
  "let a = I32::MIN; -a * 0I32",
  // Unsigned unary minus is proven only for a value known to be 0.
  "let x : U8 = -1U8; 0",
  "-1U8",
  "fn f(x : U8) : U8 => -x; f(1U8)",
  // The right operand of && needs the left operand's narrowing, and so does a right operand of ||.
  "fn f(a : I32) : I32 => { if (a - 1I32 >= 0I32) { a - 1I32 } else 0I32 } f(5I32)",
  "fn f(a : I32) : I32 => { if (a >= 1I32 || a - 1I32 >= 0I32) { a - 1I32 } else 0I32 } f(5I32)",
])("the operator is not proven, so %s is refused", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});

