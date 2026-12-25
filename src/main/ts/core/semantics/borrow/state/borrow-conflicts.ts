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
  Ends = "ends",
  Copies = "copies",
  Parts = "parts",
  Takes = "takes",
  Holds = "holds",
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

/**
 * A value of the family ends here, gets a second owner here, or has a part moved out of it here. It is recorded whether or not the family has a drop yet, so
 * a fn declared before a drop still says what its calls do to the values that reach it. Holds records, under the name of a type
 * parameter, that a returned closure owns a value of it.
 */
export interface FamilyEvent {
  readonly kind: EventKind.Ends | EventKind.Copies | EventKind.Parts | EventKind.Holds;
  readonly family: string;
}

/** A body moves the binding with this id here, or calls a fn that does. It is recorded whether or not the value has a drop yet. */
export interface TakeEvent {
  readonly kind: EventKind.Takes;
  readonly id: number;
}

export type FlowEvent = UseEvent | AccessEvent | FamilyEvent | TakeEvent;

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

/**
 * The error for a use of a moved name. path is the moved path: "" for the whole value, or
 * the path of a part such as "1" or "0.x", whose fix reassigns that part. noun says what
 * the name holds.
 */
export function useAfterMove(source: string, name: string, path: string, through: boolean, noun = "array", field = false): InterpretTuffError {
  if (field && path === "" && !through) {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} was moved, but an out fn reads it, so it is a field of the struct that cannot be moved`,
      "an out fn reads the name as a field of its struct, which the struct keeps while it lives, so moving the name would leave the field empty.",
      `read ${echoInput(name)} in place instead of moving it, since an out fn reads it as a field.`,
    );
  }

  const example = noun === "struct" ? "Name { ... }" : noun === "function value" ? "<another function value>" : "[1]";
  if (through) {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} refers to ${noun === "array" ? "an" : "a"} ${noun} that was moved, so the reference cannot be used`,
      "the reference points into a value that was moved out, so reading it would read a value that no longer exists.",
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = ${example};, or stop using it after the move.`,
    );
  }
  if (path === "") {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} was moved, so its ${noun} cannot be used until it is given a new value`,
      "the whole value was moved out of its name, so the name holds nothing usable until it is given a new value.",
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = ${example};, or stop using it after the move.`,
    );
  }

  const indexes = path.split(".").map((part) => (/^[0-9]+$/.test(part) ? `[${part}]` : `.${part}`)).join("");
  return interpretError(
    InterpretTuffReason.UseAfterMove,
    FILES.moves,
    echoInput(source),
    `${echoInput(name)}${indexes} was moved out of ${echoInput(name)}, so ${echoInput(name)} cannot be used until ${echoInput(name)}${indexes} is given a new value`,
    "a part of the value was moved out, and that part is not usable until it is given a new value.",
    `give ${echoInput(name)}${indexes} a new value, such as ${echoInput(name)}${indexes} = ...;, which makes ${echoInput(name)} usable again, or stop using ${echoInput(name)} after the move.`,
  );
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
