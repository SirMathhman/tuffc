// The drops that a block runs, replayed in the borrow walk after the statement at which each one runs.
import { dropFamilyKey, dropNames, droppedBy } from "../types/drop-keys.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, err, type Result } from "../../../diagnostics/result.ts";
import type { Expr, FnStatement, LetStatement, Statement } from "../../syntax/ast.ts";
import { lastUse } from "../drop/last-use.ts";
import { signatureKey } from "../calls/signature.ts";
import { usable, withResult, type Flow } from "./flow.ts";
import { walkFnName } from "./walk-borrows.ts";

/** A let whose value may have a drop, and the statement position after which its value is dropped. */
export interface PendingDrop {
  /** The drops that the value may run. */
  readonly family: string;
  readonly id: number;
  readonly at: number;
}

/** The drop that a let makes due, when its value may have one. flow is the flow after the let. */
export function pendingDrop(flow: Flow, stmt: LetStatement, statements: readonly Statement[], index: number, result: Expr): PendingDrop | undefined {
  const entry = flow.scope.get(stmt.name);
  const family = entry?.kind === undefined ? undefined : dropFamilyKey(entry.kind);
  if (entry === undefined || family === undefined) return undefined;
  if (flow.scope.get(signatureKey(family))?.summary === undefined) return undefined;

  return { family, id: entry.id, at: lastUse(stmt.name, statements, index, result) };
}

/**
 * A yield or a return in the statement at position drops every value the block still owns as it leaves. Those drops are
 * replayed on each exit the statement added: the ones after that had not.
 */
export function replayOnExits(source: string, pending: readonly PendingDrop[], position: number, before: Flow, after: Flow): Result<Flow, InterpretTuffError> {
  const owned = pending.filter((drop) => drop.at >= position).map((drop) => ({ ...drop, at: position }));
  if (owned.length === 0 || after.exits === undefined) return ok(after);

  const earlier = new Set(before.exits);
  const exits: Flow[] = [];
  for (const exit of after.exits) {
    const replayed = earlier.has(exit) ? ok(exit) : replayDrops(source, owned, position, exit);
    if (!replayed.ok) return replayed;

    exits.push(replayed.value);
  }

  return ok({ ...after, exits });
}

/**
 * Replays the drops due after the statement at position, last declared first. A drop of a value that a move has taken is
 * not run, as at run time. The accesses the drop makes to outer names are checked where the drop runs.
 */
export function replayDrops(source: string, pending: readonly PendingDrop[], position: number, flow: Flow): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const drop of [...pending].reverse()) {
    if (drop.at !== position || !usable(current, drop.id)) continue;

    const replayed = walkFnName(source, drop.family, current);
    if (!replayed.ok) return err(replayed.error);

    current = withResult(replayed.value, current.result);
  }

  return ok(current);
}

/**
 * Replays the drops that the by-value parameters of a fn make due at its end, so what they do is part of what a call does.
 * inside is the flow that declares the parameters. A drop does not drop its own receiver.
 */
export function replayParamDrops(source: string, stmt: FnStatement, inside: Flow, ended: Flow): Result<Flow, InterpretTuffError> {
  if (stmt.drops !== undefined) return ok(ended);

  const own = droppedBy(stmt);
  const pending = stmt.params.flatMap((param) => {
    const entry = inside.scope.get(param.name);
    const kind = entry?.kind;
    const family = kind === undefined ? undefined : dropFamilyKey(kind);
    if (entry === undefined || kind === undefined || family === undefined || dropNames(kind)[0] === own) return [];
    if (inside.scope.get(signatureKey(family))?.summary === undefined) return [];

    return [{ family, id: entry.id, at: 0 }];
  });

  return replayDrops(source, pending, 0, ended);
}
