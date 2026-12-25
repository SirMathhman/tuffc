// How a compiled program stops at a failed check: it throws a trap, which the run turns into its diagnostic. A call from
// TypeScript of an exported fn gets that diagnostic as an Error.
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

/** Throws a diagnostic to the TypeScript that loaded a compiled file or called a fn it exports. */
export function raise(message: string, reason: InterpretTuffReason): never {
  throw Object.assign(new Error(message), { reason });
}

/** Rethrows what is neither a failed check nor a fault of tuffc, so it goes on to the caller. */
export function pass(thrown: unknown): never {
  throw thrown;
}
