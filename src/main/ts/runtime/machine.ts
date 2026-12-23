// The checks a compiled program calls: ranges, division, and the limits on a run. They fail where the interpreter fails, with
// the same reason.
import { InterpretTuffReason } from "../core/diagnostics/reason.ts";
import { argsView, viewChecks, type View, type ViewChecks } from "./views.ts";
import { fail } from "./trap.ts";
import { callHost, type HostCall, type Hosts } from "./natives.ts";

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

/** A value of a union: the tag of its member, and the member's value. */
export interface Tagged {
  readonly t: number;
  readonly v: number | bigint;
}

/** The checks of one run, which hold what is left of its limits. */
export interface Machine extends ViewChecks {
  /** Spends the step that a statement or a call costs. */
  step(): void;
  /** Stops a while loop that has already run its body this many times too often. */
  loop(runs: number): void;
  enter(): void;
  leave(): void;
  /** A plain number, which is exact only within the safe integer range. */
  safe(value: number): number;
  fit(value: number, type: string): number;
  /** An array of plain numbers, or of such arrays, with each number fitted to the type. */
  fitAll(value: unknown, type: string): unknown;
  fitBig(value: bigint, type: string): bigint;
  /** A plain number as a member of a union: the one sized type among members whose range holds it. */
  member(value: number, members: readonly (readonly [number, string])[]): Tagged;
  /** The quotient, truncated toward zero. */
  div(left: number, right: number): number;
  divBig(left: bigint, right: bigint): bigint;
  /** The position an index selects, which the array must have. */
  /** The arguments the program was given: a view of a view of the bytes of each. */
  readonly args: View;
  index(array: readonly unknown[], position: number): number;
  /** Fails a write to a part of a name that was declared without mut. */
  immutable(): never;
  /** Fails a * that reaches an array, a struct, or a reference, none of which is read or written as a whole. */
  misused(): never;
  /** Fails an operator given a value of a type it does not take. */
  mistyped(): never;
  /** Fails a let in a fn inside a generic fn whose type names a parameter of that outer fn, which it cannot see. */
  unbound(): never;
  /** Fails a value that no case of a match, or no shape of a pattern, takes. */
  unmatched(): never;
  /** The value to store over old, which must have the lengths old has. */
  sameLengths(old: unknown, value: unknown): unknown;
  /** Calls the host function of an extern fn. */
  host(call: HostCall): unknown;
  /** A copy of an array or struct, with its parts, that changes apart from it. */
  copy(value: unknown): unknown;
  /** An array of count copies of a value. Each element is a step, so a long array cannot exhaust memory. */
  repeat(value: unknown, count: number): unknown[];
}

/** The first lengths that differ between old and value, at the top or at the same position in a nested array. */
function lengthsThatDiffer(old: unknown, value: unknown): readonly [number, number] | undefined {
  if (!Array.isArray(old) || !Array.isArray(value)) return undefined;
  if (old.length !== value.length) return [old.length, value.length];

  for (const [index, part] of old.entries()) {
    const found = lengthsThatDiffer(part, value[index]);
    if (found !== undefined) return found;
  }

  return undefined;
}

function copyOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyOf);

  // A union's value is copied with it. A reference is shared, so it is not copied.
  return typeof value === "object" && value !== null && "t" in value && "v" in value ? { t: value.t, v: copyOf(value.v) } : value;
}

function overflow(value: number | bigint, type: string, low: number | bigint, high: number | bigint): never {
  return fail(InterpretTuffReason.Overflow, `${value} is outside the range of ${type}, which holds ${low} to ${high}`, "a value must stay inside the range of its type, and this one leaves it.", `keep the value between ${low} and ${high}, or use a type with a wider range.`);
}

function byZero(): never {
  return fail(InterpretTuffReason.DivisionByZero, "the divisor after / is 0", "a number cannot be divided by zero, so the division has no result.", "use a non-zero divisor.");
}

function fitted(value: unknown, type: string): unknown {
  if (Array.isArray(value)) return value.map((part) => fitted(part, type));
  if (typeof value !== "number") return value;

  const big = BIG_RANGES.get(type);
  if (big !== undefined) {
    const whole = BigInt(value);
    return whole >= big[0] && whole <= big[1] ? whole : overflow(value, type, big[0], big[1]);
  }

  const [low, high] = RANGES.get(type) ?? [0, 0];
  return value >= low && value <= high ? value : overflow(value, type, low, high);
}

/** A new set of checks, with its limits unspent. */
export function newMachine(args: readonly string[], hosts: Hosts = {}): Machine {
  let steps = MAX_STEPS;
  let depth = 0;
  const step = (): void => {
    if (steps === 0) fail(InterpretTuffReason.LoopLimit, `the program ran more than ${MAX_STEPS} statements and calls in total, so it was stopped`, "each statement and call uses one step of a fixed budget, so a program cannot run forever.", "reduce the nesting, the bounds of the loops, or the calls so the program runs fewer steps.");

    steps -= 1;
  };

  return {
    args: argsView(args),
    ...viewChecks(step),
    step,
    index(array, position) {
      return position >= 0 && position < array.length ? position : fail(InterpretTuffReason.IndexOutOfRange, `index ${position} is outside the array, which has ${array.length} elements`, "the index selects an element, and no element exists at that position.", `use an index from 0 to ${array.length - 1}.`);
    },
    copy: copyOf,
    host: (call) => callHost(hosts, step, call),
    immutable() {
      return fail(InterpretTuffReason.ImmutableAssignment, "a part of a name declared without mut was assigned", "only a name declared with mut has parts that can be assigned.", "declare the name with let mut.");
    },
    misused() {
      return fail(InterpretTuffReason.ReferenceMisuse, "a * reaches an array, a struct, or another reference", "a * reads and writes one number, boolean, or reference.", "reach one element or field instead, or add one more *.");
    },
    mistyped() {
      return fail(InterpretTuffReason.TypeMismatch, "an operator is given a value of a type it does not take", "each operator takes values of certain types.", "give the operator a value of its type, such as a boolean after !.");
    },
    unbound() {
      return fail(InterpretTuffReason.MalformedExpression, "the type of a let names a type parameter of an enclosing fn", "the body of a nested fn cannot see the type parameters of the fn around it.", "declare the let outside the nested fn, or pass the value as a parameter.");
    },
    unmatched() {
      return fail(InterpretTuffReason.TypeMismatch, "no case matches the value", "a match, and a let of a pattern, must take every value they are given, and this one took none.", "add a case _ => value; as the last case, or write a pattern of the value's shape.");
    },
    sameLengths(old, value) {
      const found = lengthsThatDiffer(old, value);
      return found === undefined ? value : fail(InterpretTuffReason.TypeMismatch, `an array of ${found[0]} elements takes a value of ${found[1]}`, "an array's length is part of its type, so it cannot take a value of another length.", "assign an array with the same number of elements.");
    },
    repeat(value, count) {
      const elements: unknown[] = [];
      for (let index = 0; index < count; index += 1) {
        step();
        elements.push(copyOf(value));
      }

      return elements;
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
    fitAll(value, type) {
      return fitted(value, type);
    },
    fitBig(value, type) {
      const [low, high] = BIG_RANGES.get(type) ?? [0n, 0n];
      return value >= low && value <= high ? value : overflow(value, type, low, high);
    },
    member(value, members) {
      const holding = members.filter(([, type]) => {
        const [low, high] = RANGES.get(type) ?? BIG_RANGES.get(type) ?? [0, -1];
        return value >= low && value <= high;
      });
      const [only] = holding;
      if (holding.length !== 1 || only === undefined) return fail(InterpretTuffReason.TypeMismatch, `the plain number ${value} fits ${holding.length} members of its union`, "a plain number takes a member of a union only when exactly one member holds it.", "write the number with the suffix of its member.");

      return { t: only[0], v: BIG_RANGES.has(only[1]) ? BigInt(value) : value };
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
