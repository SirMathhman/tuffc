import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

// Every way of making a value with a drop, met with every place it can end. Each value made must be dropped exactly once,
// so n counts the drops and the expected number is how many values the program makes.
const BASE = "struct B { id : I32 } struct W { a : B, b : B } let mut n = 0; fn drop(B.this) : Void => { n = n + 1; }; " +
  "fn one() : B => B { id : 1 }; fn mk() : W => W { a : one(), b : one() }; fn take(w : W) : Void => {}; fn pair(a : B, b : B) : W => W { a : a, b : b }; ";

/** An expression that gives a W, and so makes two values. */
const SOURCES = [
  "mk()",
  "W { a : one(), b : B { id : 2 } }",
  "if (true) mk() else mk()",
  "pair(one(), one())",
];

/** A program that ends the W which its source gives. */
const SINKS: readonly ((source: string) => string)[] = [
  (source) => `{ let w = ${source}; }`,
  (source) => `{ ${source}; }`,
  (source) => `take(${source});`,
  (source) => `{ let { a, b } = ${source}; }`,
  (source) => `{ let { a } = ${source}; }`,
  (source) => `{ let { b } = ${source}; let y = b; }`,
  (source) => `{ let v = (${source}).a.id; }`,
  (source) => `{ let y = (${source}).b; }`,
  (source) => `{ let v = match (${source}) { case { a } => a.id; }; }`,
  (source) => `{ let w = ${source}; let y = w.a; }`,
  (source) => `{ let v = [${source}, ${source}]; }`,
  (source) => `for (w in [${source}]) {}`,
];

const CASES = SOURCES.flatMap((source) =>
  SINKS.map((sink, index): [string, number] => {
    const program = sink(source);
    return [`${BASE}${program} n`, program.split(source).length === 3 ? 4 : 2];
  }),
);

test.each<[string, number]>(CASES)("interpretTuff(%p) drops %p values", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});
