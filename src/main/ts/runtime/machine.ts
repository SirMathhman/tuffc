// The checks a compiled program calls: ranges and division. They fail where the interpreter fails, with
// the same reason. Division has no zero check: the checker proves each divisor non-zero before the run.
import { InterpretTuffReason } from "../core/diagnostics/reason.ts";
import { argsView, viewOps, type View, type ViewOps } from "./views.ts";
import { fail } from "./trap.ts";
import type { Hosts } from "./hosts.ts";

/** The smallest and largest value of each sized type held as a number. */
export const RANGES: ReadonlyMap<string, readonly [number, number]> = new Map([
  ["u8", [0, 255]],
  ["u16", [0, 65535]],
  ["u32", [0, 4294967295]],
  ["i8", [-128, 127]],
  ["i16", [-32768, 32767]],
  ["i32", [-2147483648, 2147483647]],
]);

/** The smallest and largest value of each sized type held as a bigint. */
export const BIG_RANGES: ReadonlyMap<string, readonly [bigint, bigint]> = new Map([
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

/** The checks of one run. */
export interface Machine extends ViewOps {
  /** A plain number, which is exact only within the safe integer range. */
  safe(value: number): number;
  fit(value: number, type: string): number;
  /** An array of plain numbers, or of such arrays, with each number fitted to the type. */
  fitAll(value: unknown, type: string): unknown;
  fitBig(value: bigint, type: string): bigint;
  /** The quotient, truncated toward zero. */
  div(left: number, right: number): number;
  divBig(left: bigint, right: bigint): bigint;
  /** The arguments the program was given: a view of a view of the bytes of each. */
  readonly args: View;
  /** The host functions, which extern fns call. */
  readonly hosts: Hosts;
  /** A copy of an array or struct, with its parts, that changes apart from it. */
  copy(value: unknown): unknown;
  /** An array of count copies of a value. */
  repeat(value: unknown, count: number): unknown[];
}

/**
 * A copy of an array, struct, or union value. A reference or view is shared, so it is not copied: it has the key "&", which no
 * field of a struct can be named. "&drop" is the drop a value carries, which its copy does not.
 */
function copyOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyOf);
  if (typeof value !== "object" || value === null || "&" in value) return value;

  return Object.fromEntries(Object.entries(value).flatMap(([key, part]) => (key === "&drop" ? [] : [[key, copyOf(part)]])));
}

function overflow(value: number | bigint, type: string, low: number | bigint, high: number | bigint): never {
  return fail(InterpretTuffReason.Overflow, `${value} is outside the range of ${type}, which holds ${low} to ${high}`, "a value must stay inside the range of its type, and this one leaves it.", `keep the value between ${low} and ${high}, or use a type with a wider range.`);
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

/** A new set of checks. */
export function newMachine(args: readonly string[], hosts: Hosts = {}): Machine {
  return {
    args: argsView(args),
    ...viewOps,
    copy: copyOf,
    hosts,
    repeat(value, count) {
      const elements: unknown[] = [];
      for (let index = 0; index < count; index += 1) {
        elements.push(copyOf(value));
      }

      return elements;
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
    div(left, right) {
      // The remainder is exact, so taking it away first leaves an exact division.
      return (left - (left % right)) / right;
    },
    divBig(left, right) {
      return left / right;
    },
  };
}
