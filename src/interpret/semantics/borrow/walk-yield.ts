// The move check's walk of a yield. A yield leaves the block that holds it: the statements after it do not run on its path,
// and the flow of the path at the yield is one of the ways out of the block, which the block's end joins.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import type { ReturnStatement, YieldStatement } from "../../syntax/ast.ts";
import { merge, type Flow } from "./flow.ts";
import type { Walk } from "./walk-borrows.ts";

/** Walks a yield: its value is moved out of the block, and the path from here ends in an exit that holds its flow. */
export function walkYield(source: string, stmt: YieldStatement | ReturnStatement, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const value = walk(source, stmt.value, flow, true);
  if (!value.ok) return value;

  const leaving: Flow = { ...value.value, exits: [], unreachable: false };
  return ok({ ...value.value, exits: [...(value.value.exits ?? []), leaving], unreachable: true });
}

/**
 * The flow after two paths join, as merge gives it, except that a path a yield left does not continue: its flow passes on only
 * as exits, and the flow after the join is the other path's.
 */
export function joinPaths(base: Flow, a: Flow, b: Flow): Flow {
  if (a.unreachable === true && b.unreachable === true) return { ...merge(base, a, b), unreachable: true };
  if (a.unreachable === true) return { ...b, exits: [...(a.exits ?? []), ...(b.exits ?? [])] };
  if (b.unreachable === true) return { ...a, exits: [...(a.exits ?? []), ...(b.exits ?? [])] };

  return merge(base, a, b);
}
