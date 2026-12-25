// The drops that a block runs, replayed in the borrow walk after the statement at which each one runs.
import { dropNames, droppedBy } from "../../types/drop-keys.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, err, type Result } from "../../../diagnostics/result.ts";
import type { Expr, FnStatement, Statement } from "../../../syntax/base/ast.ts";
import type { Flow } from "../state/flow.ts";
import { endValues, hasDrop, ownFamilies, partTaken, reachableFamilies, SOME_ELEMENT, WHOLE } from "./drop-effects.ts";
import { eachResult } from "../../../diagnostics/result-loops.ts";

/** A let whose value may have a drop, and the statement position after which its value is dropped. */
export interface PendingDrop {
  /** The families of the drops that the value may run. */
  readonly families: readonly string[];
  readonly id: number;
  /** The families of the value itself, whose drop needs every part of it. */
  readonly own: readonly string[];
  readonly at: number;
}

/** The end that owning a name makes due after the statement at position at, when its value may have a drop, now or later. */
export function pendingDrop(flow: Flow, name: string, at: number): PendingDrop | undefined {
  const entry = flow.scope.get(name);
  const families = reachableFamilies(entry?.kind);
  // A view is of a value that another place owns, and ends.
  if (entry === undefined || entry.view === true || families.length === 0) return undefined;

  return { families, id: entry.id, own: ownFamilies(entry.kind), at };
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
  return eachResult(after.exits, (exit) => {
    return (earlier.has(exit) ? ok(exit) : replayDrops(source, owned, position, exit)).andThen((replayed) => {
      exits.push(replayed);
      return ok(undefined);
    });
  }).map(() => ({ ...after, exits }));
}

/**
 * Replays the drops due after the statement at position, last declared first. A drop of a value that a move has taken is
 * not run, as at run time. The accesses the drop makes to outer names are checked where the drop runs.
 */
export function replayDrops(source: string, pending: readonly PendingDrop[], position: number, flow: Flow): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const drop of [...pending].reverse()) {
    const moved = current.moved.get(drop.id);
    // A value moved on every path is dropped by its new owner. Otherwise it may still drop here, what is left of it.
    if (drop.at !== position || current.surely?.has(drop.id) === true) continue;
    if ([...(moved ?? [])].some((path) => path !== WHOLE && path !== SOME_ELEMENT) && drop.own.some((family) => hasDrop(current, family))) return err(partTaken(source));

    const replayed = endValues(source, current, drop.families);
    if (!replayed.ok) return err(replayed.error);

    current = replayed.value;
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
    const families = reachableFamilies(kind);
    if (entry === undefined || kind === undefined || families.length === 0 || dropNames(kind)[0] === own) return [];

    return [{ families, id: entry.id, own: ownFamilies(kind), at: 0 }];
  });

  return replayDrops(source, pending, 0, ended);
}
