// The move check's walk of a yield. A yield leaves the block that holds it: the statements after it do not run on its path,
// and the loans of its value are part of what that block's value may borrow.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import type { YieldStatement } from "../../syntax/ast.ts";
import { merge, type Flow } from "./flow.ts";
import { NO_LOANS, unionLoans } from "./loans.ts";
import type { Walk } from "./walk-borrows.ts";

/** Walks a yield: its value is moved out of the block, and the path from here ends in the block's exits. */
export function walkYield(source: string, stmt: YieldStatement, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const value = walk(source, stmt.value, flow, true);
  if (!value.ok) return value;

  return ok({ ...value.value, exits: unionLoans([value.value.exits ?? NO_LOANS, value.value.result]), unreachable: true });
}

/**
 * The flow after two paths join, as merge gives it, except that a path a yield left does not continue: only its exits pass on,
 * and the flow after the join is the other path's.
 */
export function joinPaths(base: Flow, a: Flow, b: Flow): Flow {
  const exits = unionLoans([a.exits ?? NO_LOANS, b.exits ?? NO_LOANS]);
  if (a.unreachable === true && b.unreachable === true) return { ...merge(base, a, b), exits, unreachable: true };
  if (a.unreachable === true) return { ...b, exits };
  if (b.unreachable === true) return { ...a, exits };

  return merge(base, a, b);
}
