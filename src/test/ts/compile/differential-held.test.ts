// Generates programs from a fixed seed that use arrays, for loops, references, structs and strings, with indexes that are
// sometimes out of range, and runs each through both sides.
import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { declined } from "./declines.ts";
import { guarded } from "../guards.ts";
import { outcomeOf } from "../outcome.ts";

const PROGRAMS = 800;
/** How many programs one test checks, so that no test nears the time limit of a single test. */
const PER_TEST = 200;

/** What every program declares first. */
const STATE =
  "struct P { mut x : I32, y : I32 } let mut a = [1I32, 2I32, 3I32]; let mut g = [[1I32, 2I32], [3I32, 4I32]]; let mut p = P { x : 1I32, y : 2I32 }; let mut n = 1I32; let mut k = 0USize;";

/** The declarations a program takes when it names them, so that each program stays within the source limit. */
const DECLARATIONS: readonly (readonly [string, string])[] = [
  ["h", "let h = (x : I32) => plusI32(x, 1I32);"],
  ["apply", "fn apply(g : &(I32) => I32, v : I32) => plusI32(g(v), v);"],
  ["Q", "struct Q { v : I32 | Bool }"],
  ["early", "fn early(v : I32) : I32 => { let b = [v, if (v > 2I32) { return v; 0I32 } else 1I32]; let q = P { x : if (v > 1I32) { return 8I32; 0I32 } else b[1], y : 2I32 }; plusI32(a[if (v > 0I32) { return 9I32; 0USize } else 0USize], q.x) }"],
  ["put", "fn put(s : &mut [I32], i : USize, v : I32) => { if (i < s.length) { s[i] = v; } v }"],
  ["same", "fn same<T : Int>(v : T) : T => { let mut m = 1; m = v; if (v is I32) m + 1 else v }"],
  ["bump", "fn bump(q : &mut P, v : I32) => { q.x = v; v }"],
  ["C", "fn C(v : I32) => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } let w = plusI32(v, 1I32); out let mut m = v; out fn get() => plusI32(m, w); out fn add(d : I32) : Void => { m = plusI32(m, d); } out fn both() => plusI32(get(), get()); this }"],
  ["first", "fn first(s : &[I32]) => if (s.length > 0USize) s[0] else 0I32;"],
  ["set", "fn set(r : &mut I32, v : I32) => { *r = v; v }"],
  ["total", "fn total(q : P) => plusI32(q.x, q.y);"],
];

/** The program of the statements and the final value, with the declarations they name. */
function program(body: string): string {
  const named = (name: string, text: string): boolean => new RegExp(`\\b${name}\\b`).test(text);
  // apply is only ever given h or a closure that may call h.
  const used = DECLARATIONS.filter(([name]) => named(name, body) || (name === "h" && named("apply", body)));

  return guarded([STATE, ...used.map(([, text]) => text), body].join(" "));
}

interface Generator {
  state: number;
}

function pick(gen: Generator, choices: readonly string[]): string {
  gen.state = (gen.state * 48271) % 2147483647;
  return choices[gen.state % choices.length] ?? "";
}

function index(gen: Generator): string {
  return pick(gen, ["0", "1", "2", "k", "plusUSize(k, 1USize)", "0", "1", "3"]);
}

function value(gen: Generator, depth: number): string {
  if (depth <= 0) return pick(gen, ["1I32", "2I32", "7I32", "n", "p.x", "p.y", "5I32"]);

  const inner = (): string => value(gen, depth - 1);
  return pick(gen, [
    `a[${index(gen)}]`,
    `g[${pick(gen, ["0", "1", "2"])}][${pick(gen, ["0", "1", "k"])}]`,
    `plusI32(${inner()}, ${inner()})`,
    `divideI32(${inner()}, ${inner()})`,
    `first(&a)`,
    `set(&mut n, ${inner()})`,
    `total(P { x : p.x, y : p.y })`,
    `P { x : ${inner()}, y : ${inner()} }.y`,
    `[${inner()}, ${inner()}][${index(gen)}]`,
    `(if (args.length == 2USize && "ab" == args[${pick(gen, ["0", "1"])}]) ${inner()} else ${inner()})`,
    "n",
    `h(${inner()})`,
    `apply(h, ${inner()})`,
    `early(${inner()})`,
    `C(${inner()}).both()`,
    `C(${inner()}).m`,
    `p.bump(${inner()})`,
    `same(${inner()})`,
    `plusU8(same(2U8), same(${pick(gen, ["1U8", "254U8"])}))`,
    `apply((z) => plusI32(z, ${inner()}), ${inner()})`,
    `apply((z : I32) => apply(h, z), ${inner()})`,
  ]);
}

function statement(gen: Generator, depth: number): string {
  const inner = (): string => value(gen, depth);
  if (depth <= 0) return `n = ${inner()};`;

  const body = (): string => statement(gen, depth - 1);
  return pick(gen, [
    `n = ${inner()};`,
    `n = plusI32(n, ${inner()});`,
    `a[${index(gen)}] = ${inner()};`,
    `g[${pick(gen, ["0", "1", "2"])}][${pick(gen, ["0", "1", "k"])}] = ${inner()};`,
    `p.x = ${inner()};`,
    `k = ${pick(gen, ["0USize", "1USize", "plusUSize(k, 1USize)", `"é!".length`])};`,
    `{ let r = &mut n; *r = ${inner()}; *r = plusI32(*r, 1I32); }`,
    `for (e in a) { n = plusI32(n, e); ${body()} }`,
    `if (${inner()} < ${inner()}) { ${body()} } else { ${body()} }`,
    `{ let b = [n; 3]; n = plusI32(b[${index(gen)}], 1I32); }`,
    `{ let s = &a; n = plusI32(s[${index(gen)}], 1I32); }`,
    `n = match (${inner()}) { case 1 => ${inner()}; case 2 => ${inner()}; case _ => ${inner()}; };`,
    `n = match (P { x : p.x, y : p.y }) { case { x, y } => plusI32(plusI32(x, y), ${inner()}); };`,
    `{ let { x, y } = P { x : p.x, y : n }; n = plusI32(x, y); }`,
    `{ let [u, v, w] = [${inner()}, n, ${inner()}]; n = plusI32(u, w); }`,
    `{ let &[u, v, w] = a; n = *v; }`,
    `if (a is [u, v, w]) { n = v; } else { n = 0I32; }`,
    `{ let c = ${inner()}; c = ${inner()}; }`,
    `{ let b = [${inner()}, ${inner()}]; b[${index(gen)}] = ${inner()}; }`,
    `n = put(&mut a[${pick(gen, ["0..2", "1..", ".."])}], ${index(gen)}, ${inner()});`,
    `{ let q = Q { v : ${pick(gen, ["true", "1I32", "n"])} }; if (q.v is I32) { n = plusI32(n, 1I32); } else { n = ${inner()}; } }`,
    `{ let u : I32 | Bool = ${pick(gen, ["false", "2I32"])}; if (u is Bool) { ${body()} } }`,
    `{ let mut o = C(${inner()}); o.add(${inner()}); ${body()} n = plusI32(o.get(), o.m); }`,
    `{ let m = n; let f = () => plusI32(m, ${inner()}); ${body()} n = f(); }`,
    `{ let mut t = 0I32; let f = (z : I32) => { t = plusI32(t, z); t }; f(${inner()}); n = f(${inner()}); }`,
    `n = { ${body()} if (n > 3I32) yield ${inner()}; ${inner()} };`,
  ]);
}

const gen: Generator = { state: 4321 };
const SOURCES = Array.from({ length: PROGRAMS }, () => {
  const statements = Array.from({ length: Number(pick(gen, ["1", "2", "3", "4"])) }, () => statement(gen, 2)).join(" ");
  return program(`${statements} plusI32(plusI32(plusI32(plusI32(n, a[0]), a[2]), g[1][1]), p.x)`);
});
const STARTS = Array.from({ length: Math.ceil(PROGRAMS / PER_TEST) }, (_, part) => part * PER_TEST);

test.each(STARTS)("the interpreter and the compiler agree on programs that use arrays, references, structs and strings, from %i", (start) => {
  const failures: string[] = [];
  let ran = 0;
  const chunk = SOURCES.slice(start, start + PER_TEST);
  for (const source of chunk) {
    const result = outcomeOf(interpretAndCompileTuff(source, {}, ["ab", "c"]));
    if (result.ok) ran += 1;

    const mismatched = !result.ok && result.error.reason === InterpretTuffReason.BackendMismatch;
    if (mismatched || (!result.ok && declined(source))) failures.push(source);
  }

  expect(failures.slice(0, 3)).toEqual([]);
  expect(ran / chunk.length).toBeGreaterThan(0.2);
});
