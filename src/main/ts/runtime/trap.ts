// How a compiled program stops at a failed check: it throws a trap, which the run turns into its diagnostic.
import type { InterpretTuffReason } from "../core/diagnostics/reason.ts";

/** A failed check: the reason it shares with the interpreter, and what failed, why, and how to fix it. */
export interface Trap {
  readonly trap: true;
  readonly reason: InterpretTuffReason;
  readonly cause: string;
  readonly why: string;
  readonly fix: string;
}

export function fail(reason: InterpretTuffReason, cause: string, why: string, fix: string): never {
  const trap: Trap = { trap: true, reason, cause, why, fix };
  throw trap;
}

export function isTrap(thrown: unknown): thrown is Trap {
  return typeof thrown === "object" && thrown !== null && "trap" in thrown && thrown.trap === true;
}

/** Lets what was thrown go on: a failed check past code that catches what a host throws, or a host's throw on replay. */
export function pass(thrown: unknown): never {
  throw thrown;
}
