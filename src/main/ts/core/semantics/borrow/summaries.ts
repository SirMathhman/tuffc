// What a function's body does to the bindings outside it, and doing it again at each call.
import {
  type Flow,
  type OuterAccess,
  type Summary,
  accessAt,
  storedIn,
  withEvent,
} from "./state/flow.ts";
import { NO_LOANS, paramOfExternal, type Loans } from "./state/loans.ts";
import { EventKind } from "./state/borrow-conflicts.ts";

/** Whether an owner is declared by the function whose parameters begin at the mark, or stands for one of them. */
export function isOwn(owner: number, mark: number): boolean {
  return owner >= mark || (owner < 0 && paramOfExternal(owner) >= mark);
}

function outside(loans: Loans, mark: number): Loans {
  return new Map([...loans].filter(([owner]) => !isOwn(owner, mark)));
}

/**
 * What the body did to the bindings declared before the mark. before is the flow at the
 * declaration, and externals holds the holder each parameter's references point to, if any.
 */
export function summarize(before: Flow, body: Flow, externals: readonly (number | undefined)[], mark: number): Summary {
  const accesses = new Map<string, OuterAccess>();
  const uses = new Set<number>();
  const drops = new Set<string>();
  const copies = new Set<string>();
  const parts = new Set<string>();
  const taken = new Set<number>();
  for (const event of body.events.slice(before.events.length)) {
    if (event.kind === EventKind.Use) {
      if (!isOwn(event.id, mark) && before.holders.has(event.id)) uses.add(event.id);

      continue;
    }

    if (event.kind === EventKind.Takes) {
      if (!isOwn(event.id, mark)) taken.add(event.id);

      continue;
    }

    if (event.kind !== EventKind.Access) {
      const into = event.kind === EventKind.Ends ? drops : event.kind === EventKind.Copies ? copies : parts;
      into.add(event.family);
      continue;
    }

    const { name, owner, write, moving, exclusive } = event;
    if (!isOwn(owner, mark)) accesses.set(`${owner} ${write} ${moving} ${exclusive}`, { name, owner, write, moving, exclusive });
  }

  const stores = [...body.holders].flatMap(([id, holder]): readonly (readonly [number, Loans])[] => {
    const earlier = before.holders.get(id);
    return earlier === undefined || earlier === holder ? [] : [[id, outside(holder.loans, mark)]];
  });
  const params = externals.map((id) => (id === undefined ? NO_LOANS : outside(body.holders.get(id)?.loans ?? NO_LOANS, mark)));

  const takes = [...taken].map((id) => ({ id, surely: body.surely?.has(id) === true }));

  return { takes, accesses: [...accesses.values()], uses: [...uses], stores, params, drops: [...drops], copies: [...copies], parts: [...parts] };
}

/** Does again what a function's body does to the outer bindings: its accesses, its uses, and its stores. */
export function replay(flow: Flow, summary: Summary): Flow {
  let current = flow;
  for (const { name, owner, write, moving, exclusive } of summary.accesses) {
    current = withEvent(current, accessAt(current, name, owner, write, moving, exclusive));
  }
  for (const id of summary.uses) current = withEvent(current, { kind: EventKind.Use, id });

  for (const [id, loans] of summary.stores) current = storedIn(current, [id], loans);

  return current;
}
