// The checks a compiled program calls: ranges, division, and the limits on a run. They fail where the interpreter fails, with
// the same reason.
import { InterpretTuffReason } from "../core/diagnostics/reason.ts";
import { fail } from "./trap.ts";

/** The most statements and calls one run takes, as in the interpreter. */
const MAX_STEPS = 1_000_000;

/** The most times one while loop runs its body, as in the interpreter. */
const MAX_LOOPS = 10_000;

/** The most calls that nest, as in the interpreter. */
const MAX_DEPTH = 200;

/** The smallest and largest value of each sized type held as a number. */
const RANGES: ReadonlyMap<string, readonly [number, number]> = new Map([
  ["u8", [0, 255]],
  ["u16", [0, 65535]],
  ["u32", [0, 4294967295]],
  ["i8", [-128, 127]],
  ["i16", [-32768, 32767]],
  ["i32", [-2147483648, 2147483647]],
]);

/** The smallest and largest value of each sized type held as a bigint. */
const BIG_RANGES: ReadonlyMap<string, readonly [bigint, bigint]> = new Map([
  ["u64", [0n, 18446744073709551615n]],
  ["i64", [-9223372036854775808n, 9223372036854775807n]],
  ["usize", [0n, 18446744073709551615n]],
  ["isize", [-9223372036854775808n, 9223372036854775807n]],
]);

/** The checks of one run, which hold what is left of its limits. */
export interface Machine {
  /** Spends the step that a statement or a call costs. */
  step(): void;
  /** Stops a while loop that has already run its body this many times too often. */
  loop(runs: number): void;
  enter(): void;
  leave(): void;
  /** A plain number, which is exact only within the safe integer range. */
  safe(value: number): number;
  fit(value: number, type: string): number;
  fitBig(value: bigint, type: string): bigint;
  /** The quotient, truncated toward zero. */
  div(left: number, right: number): number;
  divBig(left: bigint, right: bigint): bigint;
}

function overflow(value: number | bigint, type: string, low: number | bigint, high: number | bigint): never {
  return fail(InterpretTuffReason.Overflow, `${value} is outside the range of ${type}, which holds ${low} to ${high}`, "a value must stay inside the range of its type, and this one leaves it.", `keep the value between ${low} and ${high}, or use a type with a wider range.`);
}

function byZero(): never {
  return fail(InterpretTuffReason.DivisionByZero, "the divisor after / is 0", "a number cannot be divided by zero, so the division has no result.", "use a non-zero divisor.");
}

/** A new set of checks, with its limits unspent. */
export function newMachine(): Machine {
  let steps = MAX_STEPS;
  let depth = 0;

  return {
    step() {
      if (steps === 0) fail(InterpretTuffReason.LoopLimit, `the program ran more than ${MAX_STEPS} statements and calls in total, so it was stopped`, "each statement and call uses one step of a fixed budget, so a program cannot run forever.", "reduce the nesting, the bounds of the loops, or the calls so the program runs fewer steps.");

      steps -= 1;
    },
    loop(runs) {
      if (runs === MAX_LOOPS) fail(InterpretTuffReason.LoopLimit, `the while loop ran more than ${MAX_LOOPS} times, so it was stopped`, "a loop is stopped after a fixed number of runs, so a program cannot run forever.", `make the condition false sooner, so the loop ends within ${MAX_LOOPS} runs.`);
    },
    enter() {
      if (depth >= MAX_DEPTH) fail(InterpretTuffReason.LoopLimit, `the calls nest more than ${MAX_DEPTH} deep, so the program was stopped`, "a program can recurse without end, so the depth of its calls is limited.", "call fewer functions inside one another.");

      depth += 1;
    },
    leave() {
      depth -= 1;
    },
    safe(value) {
      if (!Number.isSafeInteger(value)) fail(InterpretTuffReason.TooLarge, `result ${value} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`, "a plain number is computed exactly only within the safe integer range, and this result is outside it.", "keep every intermediate result within the range, or give a large number a sized suffix, such as USize.");

      // Adding 0 turns -0, which a product or a quotient can give, into 0.
      return value + 0;
    },
    fit(value, type) {
      const [low, high] = RANGES.get(type) ?? [0, 0];
      return value >= low && value <= high ? value + 0 : overflow(value, type, low, high);
    },
    fitBig(value, type) {
      const [low, high] = BIG_RANGES.get(type) ?? [0n, 0n];
      return value >= low && value <= high ? value : overflow(value, type, low, high);
    },
    div(left, right) {
      // The remainder is exact, so taking it away first leaves an exact division.
      return right === 0 ? byZero() : (left - (left % right)) / right;
    },
    divBig(left, right) {
      return right === 0n ? byZero() : left / right;
    },
  };
}
