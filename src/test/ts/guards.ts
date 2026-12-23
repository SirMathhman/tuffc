// The checker refuses a sized + - or * that it cannot prove stays in range. A test program that combines values it does not know
// calls one of these functions, which computes inside the condition that proves it. guarded declares the ones a program calls.
// A result outside the range gives 0, which the programs never reach. A * is proven only for operands within the square root of MAX,
// since the proof reads the ranges of its operands and not their product.
import { Suffix, SUFFIX_RANGES } from "../../main/ts/core/syntax/nodes/ast-kinds.ts";

/** The largest k with k * k at most max. */
function root(max: bigint): bigint {
  let k = BigInt(Math.floor(Math.sqrt(Number(max))));

  while (k * k > max) k -= 1n;
  while ((k + 1n) * (k + 1n) <= max) k += 1n;

  return k;
}

function plus(type: Suffix): string {
  const [min] = SUFFIX_RANGES[type];
  const over = `if (a <= ${type}::MAX - b) { return a + b; }`;
  const body = min === 0n ? over : `if (b >= 0${type} && a <= ${type}::MAX - b) { return a + b; } if (b <= 0${type} && a >= ${type}::MIN - b) { return a + b; }`;

  return `fn plus${type}(a : ${type}, b : ${type}) : ${type} => { ${body} 0${type} }; `;
}

function minus(type: Suffix): string {
  const [min] = SUFFIX_RANGES[type];
  const body =
    min === 0n
      ? `if (a >= 0${type} + b) { return a - b; }`
      : `if (b <= 0${type} && a <= ${type}::MAX + b) { return a - b; } if (b >= 0${type} && a >= ${type}::MIN + b) { return a - b; }`;

  return `fn minus${type}(a : ${type}, b : ${type}) : ${type} => { ${body} 0${type} }; `;
}

function times(type: Suffix): string {
  const [min, max] = SUFFIX_RANGES[type];
  const k = root(max);
  const body = min === 0n ? `if (a <= ${k}${type} && b <= ${k}${type})` : `if (a >= -${k}${type} && a <= ${k}${type} && b >= -${k}${type} && b <= ${k}${type})`;

  return `fn times${type}(a : ${type}, b : ${type}) : ${type} => { ${body} { return a * b; } 0${type} }; `;
}

function divide(type: Suffix): string {
  const [min] = SUFFIX_RANGES[type];
  const body = min === 0n ? `return a / b;` : `if (a > ${type}::MIN) { return a / b; }`;

  return `fn divide${type}(a : ${type}, b : ${type}) : ${type} => { if (b != 0${type}) { ${body} } 0${type} }; `;
}

const DECLARATIONS: readonly [string, (type: Suffix) => string][] = [
  ["plus", plus],
  ["minus", minus],
  ["times", times],
  ["divide", divide],
];

/** The declarations of each guarded operation that the source calls, for each type. */
export function declarationsFor(source: string): string {
  return DECLARATIONS.flatMap(([name, declare]) => Object.values(Suffix).filter((type) => source.includes(`${name}${type}(`)).map((type) => declare(type))).join("");
}

/** The program with the declaration of each guarded operation it calls, for each type. */
export function guarded(source: string): string {
  return declarationsFor(source) + source;
}
