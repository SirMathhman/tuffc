import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";

/** A reference that borrows a binding, as seen at one point: its id, its name, and whether it is &mut. */
export interface Borrower {
  readonly id: number;
  readonly name: string;
  readonly writable: boolean;
}

export enum EventKind {
  Use = "use",
  Access = "access",
}

/** A use of the reference with this id, in program order. */
export interface UseEvent {
  readonly kind: EventKind.Use;
  readonly id: number;
}

/**
 * An access to an owner, in program order: a read, a write, or a move. It lists
 * the references that borrow the owner at that point.
 */
export interface AccessEvent {
  readonly kind: EventKind.Access;
  readonly name: string;
  readonly owner: number;
  readonly write: boolean;
  readonly moving: boolean;
  /** Set for a &mut borrow of the owner, which conflicts with the loop's borrow of it. */
  readonly exclusive: boolean;
  readonly borrowers: readonly Borrower[];
}

export type FlowEvent = UseEvent | AccessEvent;

/** The name of the borrow that a for loop holds on its array. It has a space, so no name in the source can clash with it. */
export const LOOP_BORROWER = "the loop";

/** A name from the source, cut short for a message. A description such as "a temporary value" has a space and stays whole. */
function shortName(name: string): string {
  return name.includes(" ") ? name : echoInput(name);
}

function borrowError(source: string, event: AccessEvent, borrower: Borrower): InterpretTuffError {
  const owner = echoInput(event.name);
  const reference = shortName(borrower.name);
  if (event.exclusive && borrower.name === LOOP_BORROWER) {
    return interpretError(
      InterpretTuffReason.ReferenceMisuse,
      FILES.moves,
      echoInput(source),
      `${owner} is borrowed with &mut while the loop borrows it, and the loop is used later`,
      "a for loop borrows its array for the whole loop, so the array cannot be borrowed with &mut while the loop runs.",
      `borrow ${owner} with & instead, or make the &mut borrow after the loop.`,
    );
  }
  if (event.moving) {
    return interpretError(
      InterpretTuffReason.MoveRejected,
      FILES.moves,
      echoInput(source),
      `${owner} is moved, but ${reference} still refers to it and is used later`,
      "moving a value takes it away from its name, and a reference that still points to it would be left with nothing.",
      `use ${reference} before moving ${owner}, or move ${owner} after ${reference} is no longer used.`,
    );
  }
  if (event.write) {
    return interpretError(
      InterpretTuffReason.ReferenceMisuse,
      FILES.moves,
      echoInput(source),
      `${owner} is written while ${reference} borrows it, and ${reference} is used later`,
      "a write to the owner changes what the reference sees, and the reference is still used after it.",
      `write through ${reference} instead, or use ${reference} only before writing ${owner}.`,
    );
  }

  return interpretError(
    InterpretTuffReason.ReferenceMisuse,
    FILES.moves,
    echoInput(source),
    `${owner} is read while ${reference} holds a &mut borrow of it, and ${reference} is used later`,
    "a &mut borrow gives its holder exclusive use of the owner, and a read through another name breaks that.",
    `read through ${reference} instead, or use ${reference} only before reading ${owner}.`,
  );
}

/**
 * Checks the recorded accesses against the uses of the references that borrow
 * them. A write or move conflicts with any borrow used later; a read conflicts
 * only with a &mut borrow used later. A borrow ends at its last use.
 */
export function borrowConflicts(source: string, events: readonly FlowEvent[]): InterpretTuffError | undefined {
  for (const [index, event] of events.entries()) {
    if (event.kind !== EventKind.Access) continue;

    for (const borrower of event.borrowers) {
      const conflicts = event.write || borrower.writable || (event.exclusive && borrower.name === LOOP_BORROWER);
      if (!conflicts) continue;

      const used = events
        .slice(index + 1)
        .some((later) => later.kind === EventKind.Use && later.id === borrower.id);
      if (used) return borrowError(source, event, borrower);
    }
  }

  return undefined;
}

/** The error for a reference that would still point to a binding after the binding's scope has ended. */
export function outlives(source: string, holder: string, owner: string): InterpretTuffError {
  if (owner.startsWith(" receiver ")) {
    return interpretError(
      InterpretTuffReason.ReferenceMisuse,
      FILES.moves,
      echoInput(source),
      `${shortName(holder)} would refer to a temporary value, which ends with the statement that made it`,
      "a reference must not outlive the value it points to, and a temporary value ends with its statement.",
      "use the value the reference points to, instead of a reference to it.",
    );
  }

  return interpretError(
    InterpretTuffReason.ReferenceMisuse,
    FILES.moves,
    echoInput(source),
    `${shortName(holder)} would refer to ${echoInput(owner)}, which goes out of scope first`,
    "a reference must not outlive the value it points to, and the scope of that value ends first.",
    `declare ${echoInput(owner)} in an outer scope, or use its value instead of a reference to it.`,
  );
}
