// What the check records beside its result: the kind of each expression, which a compiler emits typed JavaScript from. The
// check also answers questions about a kind, for the move check, and such a query must not change what was recorded.
import type { Expr } from "../../syntax/base/ast.ts";
import type { Kind } from "../types/base/kinds.ts";

let depth = 0;

/** Runs run as a query: the records that the check keeps for the borrow check and the run are not written during it. */
export function asQuery<T>(run: () => T): T {
  depth += 1;
  try {
    return run();
  } finally {
    depth -= 1;
  }
}

/** Whether a query is running. */
export function isQuery(): boolean {
  return depth > 0;
}

/** The kind of each expression the check visited. A kind is undefined when it is not known before running. */
export type TypeTable = Map<Expr, Kind | undefined>;

let recording: TypeTable | undefined;

/** Runs run with every kind the check finds recorded in table. */
export function recordingInto<T>(table: TypeTable, run: () => T): T {
  const held = recording;
  recording = table;
  try {
    return run();
  } finally {
    recording = held;
  }
}

export function recordKind(expr: Expr, kind: Kind | undefined): void {
  if (recording === undefined || isQuery()) return;

  recording.set(expr, kind);
}
