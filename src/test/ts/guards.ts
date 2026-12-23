// The checker refuses an addition of sized integers that it cannot prove stays in range. A test program that adds values it does
// not know calls one of these functions, which adds inside the condition that proves it. guarded declares the ones a program calls.
// A sum outside the range gives 0, which the programs never reach.
import { Suffix, SUFFIX_RANGES } from "../../main/ts/core/syntax/nodes/ast-kinds.ts";

function declaration(type: Suffix): string {
  const [min] = SUFFIX_RANGES[type];
  const over = `if (a <= ${type}::MAX - b) { return a + b; }`;
  const body = min === 0n ? over : `if (b >= 0${type} && a <= ${type}::MAX - b) { return a + b; } if (b <= 0${type} && a >= ${type}::MIN - b) { return a + b; }`;

  return `fn plus${type}(a : ${type}, b : ${type}) : ${type} => { ${body} 0${type} } `;
}

/** The program with the declaration of each guarded addition it calls. */
export function guarded(source: string): string {
  const used = Object.values(Suffix).filter((type) => source.includes(`plus${type}(`));

  return used.map(declaration).join("") + source;
}
