// Generates programs from a fixed seed whose values have a drop that records the order of the drops in a number, so both sides
// agree only when each drop runs at the same point.
import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { declined } from "./declines.ts";
import { guarded } from "../guards.ts";
import { outcomeOf } from "../outcome.ts";

const PROGRAMS = 1500;
/** How many programs one test checks, so that no test nears the time limit of a single test. */
const PER_TEST = 500;

/** Every drop of a D writes its id after the digits of the drops before it. */
const PRELUDE =
  "let mut n = 0I32; struct D { id : I32 } fn drop(D.this) => { n = plusI32(timesI32(n, 7I32), D.this.id) / 2I32; } " +
  "fn make(i : I32) : D => D { id : i }; fn take(d : D) => d.id; fn two(a : D, b : I32) => b; fn peek(d : &D) => d.id;";

interface Generator {
  state: number;
  names: number;
}

function pick(gen: Generator, choices: readonly string[]): string {
  gen.state = (gen.state * 48271) % 2147483647;
  return choices[gen.state % choices.length] ?? "";
}

/** A statement, which may declare values and use the ones held, all of type D. */
function statement(gen: Generator, held: string[], depth: number): string {
  const value = (): string => pick(gen, ["1I32", "2I32", "3I32", "5I32"]);
  const owned = (): string => pick(gen, held.length === 0 ? ["make(4I32)"] : [...held, `make(${value()})`]);
  const declare = (text: string): string => {
    gen.names += 1;
    const name = `d${gen.names}`;
    held.push(name);
    return `let mut ${name} = ${text};`;
  };
  const block = (): string => {
    const inner = [...held];
    return Array.from({ length: Number(pick(gen, ["1", "2", "3"])) }, () => statement(gen, inner, depth - 1)).join(" ");
  };
  const simple = [
    (): string => declare(`D { id : ${value()} }`),
    (): string => declare(`make(${value()})`),
    (): string => `n = plusI32(n, take(${owned()}));`,
    (): string => `n = plusI32(n, peek(&${pick(gen, held.length === 0 ? ["n"] : held)}));`,
    (): string => `make(${value()});`,
    (): string => (held.length === 0 ? "n = plusI32(n, 1I32);" : `${pick(gen, held)} = make(${value()});`),
    (): string => (held.length === 0 ? "n = plusI32(n, 2I32);" : declare(pick(gen, held))),
  ];
  const nested = [
    (): string => `{ ${block()} }`,
    (): string => `if (n > ${value()}) { ${block()} } else { ${block()} }`,
    (): string => `for (e in [1I32, 2I32]) { ${block()} n = plusI32(n, e); }`,
    (): string => `n = plusI32(n, { ${block()} if (n > 2I32) yield ${value()}; ${block()} ${value()} });`,
    (): string => `n = plusI32(n, two(${owned()}, { ${block()} if (n > 4I32) { return n; } ${value()} }));`,
    (): string => `{ let a = [make(${value()}), make(${value()})]; n = plusI32(n, peek(&a[1])); ${block()} }`,
  ];
  const choices = depth > 0 ? [...simple, ...nested] : simple;
  const chosen = choices[Number(pick(gen, choices.map((_, index) => String(index))))];
  return chosen === undefined ? "" : chosen();
}

const gen: Generator = { state: 97, names: 0 };
const SOURCES = Array.from({ length: PROGRAMS }, () => {
  const held: string[] = [];
  const body = Array.from({ length: Number(pick(gen, ["1", "2", "3", "4"])) }, () => statement(gen, held, 2)).join(" ");
  return guarded(`${PRELUDE} fn run() : I32 => { ${body} n } let r = run(); plusI32(timesI32(r, 1000I32), n)`);
});
const STARTS = Array.from({ length: Math.ceil(PROGRAMS / PER_TEST) }, (_, part) => part * PER_TEST);

test.each(STARTS)("the interpreter and the compiler run drops at the same points, from %i", (start) => {
  const failures: string[] = [];
  let ran = 0;
  const chunk = SOURCES.slice(start, start + PER_TEST);
  for (const source of chunk) {
    const result = outcomeOf(interpretAndCompileTuff(source));
    if (result.ok) ran += 1;

    const mismatched = !result.ok && result.error.reason === InterpretTuffReason.BackendMismatch;
    if (mismatched || (!result.ok && declined(source))) failures.push(source);
  }

  expect(failures.slice(0, 2)).toEqual([]);
  expect(ran / chunk.length).toBeGreaterThan(0.2);
});
