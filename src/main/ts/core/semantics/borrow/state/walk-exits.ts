// The move check's walk of a yield or a return. Each leaves before the statements after it: the flow of the path at that point
// is an exit, which the end of the braced block joins for a yield, and the end of the fn body joins for a return.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import { StatementKind, type BreakStatement, type ContinueStatement, type Expr, type ReturnStatement, type YieldStatement } from "../../../syntax/base/ast.ts";
import { NO_LOANS } from "./loans.ts";
import { merge, unionExits, type Flow } from "./flow.ts";

/** The move check's walk of an expression, passed in so this module does not import the walkers that import it. */
export type Walk = (source: string, expr: Expr, flow: Flow, moving: boolean) => Result<Flow, InterpretTuffError>;

/** The flow whose path ends here, in an exit that holds its flow and the statement that left. */
function left(flow: Flow, origin: YieldStatement | ReturnStatement | BreakStatement | ContinueStatement): Flow {
  const leaving: Flow = { ...flow, exits: [], unreachable: false, origin };
  return { ...flow, exits: unionExits(flow, { ...flow, exits: [leaving] }), unreachable: true };
}

/** Walks a break or a continue, which takes no value: the path from here goes on after its loop, or with the loop's next run. */
export function walkLoopExit(stmt: BreakStatement | ContinueStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  return ok(left({ ...flow, result: NO_LOANS }, stmt));
}

function isBreak(exit: Flow): boolean {
  return exit.origin?.kind === StatementKind.Break;
}

function isContinue(exit: Flow): boolean {
  return exit.origin?.kind === StatementKind.Continue;
}

/**
 * The flow at the end of one run of a loop body, which is entered with base: the path that reaches the end of the body, if
 * one does, joined with each path that continued.
 */
export function withContinues(base: Flow, end: Flow): Flow {
  const exits = end.exits ?? [];
  return exits.filter(isContinue).reduce((joined, exit) => {
    const seen = new Set(joined.events);
    const events = [...base.events, ...exit.events.slice(base.events.length).filter((event) => !seen.has(event))];

    return joinPaths(base, joined, { ...exit, events });
  }, { ...end, exits: exits.filter((exit) => !isContinue(exit)) });
}

/**
 * Walks a loop with the flow it is entered with, and joins into the flow after it the paths that break out of it. The breaks
 * and continues of the loops around it are set aside while it is walked, and kept.
 */
export function withLoopExits(flow: Flow, walk: (entry: Flow) => Result<Flow, InterpretTuffError>): Result<Flow, InterpretTuffError> {
  const isOuter = (exit: Flow): boolean => isBreak(exit) || isContinue(exit);
  const entry: Flow = { ...flow, exits: flow.exits?.filter((exit) => !isOuter(exit)) };
  return walk(entry).map((looped) => {
    const exits = looped.exits ?? [];
    const rest = exits.filter((exit) => !isBreak(exit));
    const joined = joinExits(entry, { ...looped, exits: rest }, exits.filter(isBreak));

    return { ...joined, exits: [...rest, ...(flow.exits ?? []).filter(isOuter)] };
  });
}

/** Walks a yield or a return: its value is moved out, and the path from here ends in an exit that holds its flow. */
export function walkYield(source: string, stmt: YieldStatement | ReturnStatement, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const value = walk(source, stmt.value, flow, true);
  return value.map((valueValue) => left(valueValue, stmt));
}

/**
 * The flow after two paths join, as merge gives it, except that a path a yield left does not continue: its flow passes on only
 * as exits, and the flow after the join is the other path's.
 */
export function joinPaths(base: Flow, a: Flow, b: Flow): Flow {
  if (a.unreachable === true && b.unreachable === true) return { ...merge(base, a, b), unreachable: true };

  // The ids of the path that left stay taken, so a later binding cannot be mistaken for one of its bindings.
  const next = Math.max(a.next, b.next);
  if (a.unreachable === true) return { ...b, next, exits: unionExits(a, b) };
  if (b.unreachable === true) return { ...a, next, exits: unionExits(a, b) };

  return merge(base, a, b);
}

/**
 * The flow with the given exits joined into it, at the end of what they leave. base is the flow where that began. An event
 * that the flow already holds is not added again.
 */
export function joinExits(base: Flow, flow: Flow, exits: readonly Flow[]): Flow {
  return exits.reduce((joined, exit) => {
    const seen = new Set(joined.events);
    const events = [...base.events, ...exit.events.slice(base.events.length).filter((event) => !seen.has(event))];

    return merge(base, joined, { ...exit, events });
  }, flow);
}

/** Walks a fn body, whose end joins the paths that return out of it. The exits of the code around the fn are not its own. */
export function walkBody(source: string, body: Expr, entry: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const start: Flow = { ...entry, exits: [] };
  return walk(source, body, start, true).map((walked) => ({ ...joinExits(start, walked, walked.exits ?? []), exits: [], unreachable: false }));
}
