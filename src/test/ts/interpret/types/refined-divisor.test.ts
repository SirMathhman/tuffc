import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["10I32 / 2I32", 5],
  ["fn f(x : I32, y : I32 > 0) : I32 => x / y; f(10I32, 2I32)", 5],
  ["let y : I32 != 0 = 2I32; 10I32 / y", 5],
  ["let y : I32 = 2I32; if (y != 0I32) 10I32 / y else 0I32", 5],
  ["fn f(x : U8, y : U8 > 0) : U8 => x / y; f(10U8, 2U8)", 5],
])("the divisor is proven, so %s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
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
  // A block or pattern that declares the same name shadows the refined name, so its value is not proven.
  "let y : I32 != 0 = 2I32; { let y = 0I32; 10I32 / y }",
  "let y : I32 != 0 = 2I32; let [y] = [0I32]; 10I32 / y",
])("the divisor is not proven, so %s is refused", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.DivisionByZero } });
});

test("a mut name that is narrowed by an if is refused, and the fix says why", () => {
  const result = outcomeOf(interpretAndCompileTuff("let mut y : I32 = 2I32; if (y != 0I32) 10I32 / y else 0I32"));
  expect(!result.ok && result.error.fix).toContain("not mut");
});

/** Generates programs whose divisors are proven non-zero, from a fixed seed, and checks that each gives a number or a refusal. */
test("generated divisions with proven divisors give a number or a checker refusal, never a fault", () => {
  let state = 2024;
  const pick = (count: number): number => {
    state = (state * 48271) % 2147483647;
    return state % count;
  };
  const DIVISORS = ["d", "e", "2I32", "3I32"];
  const failures: string[] = [];
  let ran = 0;
  for (let index = 0; index < 300; index += 1) {
    const lines = Array.from({ length: 1 + pick(3) }, (_, number) => {
      const dividend = `${pick(20)}I32`;
      const shape = pick(3);
      const divided = `${dividend} / ${DIVISORS[pick(DIVISORS.length)] ?? "d"}`;
      if (shape === 0) return `let v${number} = ${divided};`;
      if (shape === 1) return `let v${number} = if (e != 0I32) ${dividend} / e else 0I32;`;

      return `let v${number} = { if (d != 0I32) { ${dividend} / d } else { 0I32 } };`;
    });
    const sum = lines.map((_, number) => `v${number}`).reduce((total, name) => `plusI32(${total}, ${name})`);
    const source = guarded(`let d : I32 != 0 = ${1 + pick(9)}; let e : I32 != 0 = 7; ${lines.join(" ")} ${sum}`);
    const result = outcomeOf(interpretAndCompileTuff(source));
    if (result.ok) {
      ran += 1;
      if (!Number.isInteger(result.value)) failures.push(source);
    } else if (result.error.reason === InterpretTuffReason.BackendMismatch || result.error.reason === InterpretTuffReason.InternalError) {
      failures.push(source);
    }
  }

  expect(failures.slice(0, 3)).toEqual([]);
  expect(ran).toBeGreaterThan(150);
});
