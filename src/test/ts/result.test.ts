import { expect, test } from "bun:test";
import { err, ok, type Result } from "../../main/ts/core/diagnostics/result.ts";
import { allResults, done, foldResults, goOn, loopResults } from "../../main/ts/core/diagnostics/result-loops.ts";
import { outcomeOf } from "./outcome.ts";

const good: Result<number, string> = ok(2);
const bad: Result<number, string> = err("no");

function half(value: number): Result<number, string> {
  return value % 2 === 0 ? ok(value / 2) : err("odd");
}

test("andThen runs on a value, and keeps an error as the same object", () => {
  expect(outcomeOf(good.andThen(half))).toEqual({ ok: true, value: 1 });
  expect(outcomeOf(ok(3).andThen(half))).toEqual({ ok: false, error: "odd" });
  expect<unknown>(bad.andThen(half)).toBe(bad);
});

test("map and mapErr each change one side", () => {
  expect(outcomeOf(good.map((value) => value + 1))).toEqual({ ok: true, value: 3 });
  expect<unknown>(bad.map((value) => value + 1)).toBe(bad);
  expect(outcomeOf(bad.mapErr((error) => error.length))).toEqual({ ok: false, error: 2 });
  expect<unknown>(good.mapErr((error) => error.length)).toBe(good);
});

test("match, orElse, isOk and isErr read the side", () => {
  expect([good, bad].map((result) => result.match((value) => `${value}`, (error) => error))).toEqual(["2", "no"]);
  expect([good.orElse(0), bad.orElse(0)]).toEqual([2, 0]);
  expect([good.isOk(), good.isErr(), bad.isOk(), bad.isErr()]).toEqual([true, false, false, true]);
});

test("ifPresent, ifErr and ifPresentOrElse run only for their side", () => {
  const seen: string[] = [];
  for (const result of [good, bad]) {
    result.ifPresent((value) => seen.push(`present ${value}`));
    result.ifErr((error) => seen.push(`err ${error}`));
    result.ifPresentOrElse(
      (value) => seen.push(`either ${value}`),
      (error) => seen.push(`either ${error}`),
    );
  }

  expect(seen).toEqual(["present 2", "either 2", "err no", "either no"]);
});

test("allResults and foldResults stop at the first error", () => {
  expect(outcomeOf(allResults([2, 4], half))).toEqual({ ok: true, value: [1, 2] });
  expect(outcomeOf(allResults([2, 3, 5], half))).toEqual({ ok: false, error: "odd" });
  expect(outcomeOf(foldResults([1, 2], 10, (sofar, item) => ok(sofar + item)))).toEqual({ ok: true, value: 13 });
  expect<unknown>(foldResults([1, 2], 0, () => bad)).toBe(bad);
});

test("loopResults runs a long loop without growing the stack", () => {
  const counted = loopResults(0, (turns: number) => ok(turns === 100000 ? done(turns) : goOn(turns + 1)));
  expect(outcomeOf(counted)).toEqual({ ok: true, value: 100000 });
  const failure = err("no");
  expect(outcomeOf(loopResults(0, () => failure))).toEqual({ ok: false, error: "no" });
});
