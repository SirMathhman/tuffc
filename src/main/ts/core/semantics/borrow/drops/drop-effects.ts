// What ending a value does: the drops of its family, which may be declared after the fn that ends it.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { Accessor, FnStatement, Pattern } from "../../../syntax/base/ast.ts";
import type { Bindings } from "../../../syntax/types/instantiate.ts";
import { signatureKey } from "../../calls/signature/signature.ts";
import { dropFamilyKey, familyOfDrop } from "../../types/drop-keys.ts";
import { isArrayKind, isParamKind, isRefKind, isStructKind, isUnionKind, type Kind } from "../../types/base/kinds.ts";
import { kindOfType } from "../../types/type-test.ts";
import { EventKind, useAfterMove } from "../state/borrow-conflicts.ts";
import { accessAt, declareEntry, storedIn, usable, withEvent, withResult, type Entry, type Effects, type Flow, type Summary, type Take, withMoved, withTake } from "../state/flow.ts";
import { unionLoans, type Loans } from "../state/loans.ts";
import { eachResult } from "../../../diagnostics/result-loops.ts";

/** The drop families of a value of this kind: its own, or one for each member of a union. */
/** The path that marks a whole value as moved, and the one that marks an element at an index not known before running. */
export const WHOLE = "";
export const SOME_ELEMENT = "*";

const PARAM_FAMILY = "param ";

/** The effects of a generic body, with the families of each type parameter replaced by those of the type a call gives it. */
export function forCall(effects: Effects, typeArgs: Bindings): Effects {
  const given = (families: readonly string[] | undefined, of: (kind: Kind) => readonly string[]): readonly string[] =>
    (families ?? []).flatMap((family) => {
      if (!family.startsWith(PARAM_FAMILY)) return [family];

      const type = typeArgs.get(family.slice(PARAM_FAMILY.length));
      return type === undefined ? [family] : of(kindOfType(type));
    });

  return { drops: given(effects.drops, reachableFamilies), copies: given(effects.copies, reachableFamilies), parts: given(effects.parts, ownFamilies) };
}

/** The families of the value itself, leaving out what it holds. */
export function ownFamilies(kind: Kind | undefined): readonly string[] {
  return kind === undefined ? [] : familiesOf(kind);
}

function familiesOf(kind: Kind | undefined): readonly string[] {
  if (kind === undefined) return [];
  // A type parameter stands for a kind that each call gives, so its family is named for the parameter until then.
  if (isParamKind(kind)) return [`${PARAM_FAMILY}${kind.param}`];
  if (isUnionKind(kind)) return kind.members.flatMap(familiesOf);

  const family = dropFamilyKey(kind);
  return family === undefined ? [] : [family];
}

/** The families of a value and of everything it holds by value, all of which end with it. */
export function reachableFamilies(kind: Kind | undefined, seen: Set<number> = new Set()): readonly string[] {
  if (kind === undefined) return [];
  if (isUnionKind(kind)) return kind.members.flatMap((member) => reachableFamilies(member, seen));
  if (isArrayKind(kind)) return [...familiesOf(kind), ...reachableFamilies(kind.element, seen)];
  if (!isStructKind(kind) || seen.has(kind.struct.id)) return familiesOf(kind);

  seen.add(kind.struct.id);
  return [...familiesOf(kind), ...kind.struct.fields.flatMap((field) => reachableFamilies(kindOfType(field.type), seen))];
}

/** The families of what a pattern leaves of a value it takes apart: the value's own, and each part that no name takes. */
export function restFamilies(kind: Kind | undefined, pattern: Pattern): readonly string[] {
  if (kind === undefined) return [];
  if (isArrayKind(kind)) return [...familiesOf(kind), ...(pattern.parts.some((part) => part.name === undefined) ? reachableFamilies(kind.element) : [])];
  if (!isStructKind(kind)) return familiesOf(kind);

  const named = new Set(pattern.parts.flatMap((part) => (part.name === undefined ? [] : [part.field])));
  return [...familiesOf(kind), ...kind.struct.fields.filter((field) => !named.has(field.name)).flatMap((field) => reachableFamilies(kindOfType(field.type)))];
}

/**
 * The families of the values that a path leads out of: each struct on the way, and each array of an owned type. A part moved
 * out of one of them would be missing when its own drop runs.
 */
export function partFamilies(kind: Kind | undefined, path: readonly Accessor[]): readonly string[] {
  const families: string[] = [];
  let current = kind;
  for (const step of path) {
    if (current === undefined || isRefKind(current)) return families;
    if (isStructKind(current) || (isArrayKind(current) && current.owned !== undefined)) families.push(...familiesOf(current));

    current = partKind(current, [step]);
  }

  return families;
}

/** The kind of the part that a path selects, seen through references. Undefined when it is not known. */
export function partKind(kind: Kind | undefined, path: readonly Accessor[]): Kind | undefined {
  let current = kind;
  for (const step of path) {
    while (current !== undefined && isRefKind(current)) current = current.referent;
    if (current === undefined) return undefined;

    if ("field" in step) {
      const field = isStructKind(current) ? current.struct.fields.find((candidate) => candidate.name === step.field) : undefined;
      current = field === undefined ? undefined : kindOfType(field.type);
    } else current = isArrayKind(current) ? current.element : undefined;
  }

  return current;
}

/** The flow after a part is moved out of a value of each family: an error when a drop of the family is declared. */
export function takeParts(source: string, flow: Flow, families: Iterable<string>): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const family of families) {
    if (hasDrop(current, family)) return err(partTaken(source));

    current = withEvent(current, { kind: EventKind.Parts, family });
  }

  return ok(current);
}

export function partTaken(source: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MoveRejected,
    FILES.moves,
    echoInput(source),
    "a part is moved out of a value that has its own drop",
    "the drop runs with the whole value, so it would find the part missing, or the part would be dropped twice.",
    "read the part in place, such as w.a.x, take a reference to it, such as &w.a, or remove the drop.",
  );
}

/** What the drops of a family do, as far as they are declared: the ones in scope, and those of owned types. */
function effectsOf(flow: Flow, family: string): readonly Summary[] {
  return [flow.scope.get(signatureKey(family))?.summary, flow.ownedDrops?.get(family)].filter((summary) => summary !== undefined);
}

export function hasDrop(flow: Flow, family: string): boolean {
  return effectsOf(flow, family).length > 0;
}

/**
 * The flow after a value of the family ends: the end is recorded, and each drop declared for the family does its accesses and
 * stores. The result of the flow is what those accesses borrow. A move inside a drop stays in it.
 */
export function endValue(source: string, flow: Flow, family: string, seen: Set<string> = new Set()): Result<Flow, InterpretTuffError> {
  let current = withEvent(flow, { kind: EventKind.Ends, family });
  const loans: Loans[] = [];
  if (seen.has(family)) return ok(withResult(current, unionLoans(loans)));

  seen.add(family);
  for (const summary of effectsOf(current, family)) {
    for (const access of summary.accesses) {
      if (access.moving) continue;
      if (!usable(current, access.owner)) return err(useAfterMove(source, access.name, "", false, "value"));

      current = withEvent(current, { kind: EventKind.Use, id: access.owner });
      current = withEvent(current, accessAt(current, access.name, access.owner, access.write, false, false));
      loans.push(new Map([[access.owner, access.write]]));
    }
    for (const [id, stored] of summary.stores) current = storedIn(current, [id], stored);

    const failed = eachResult(summary.drops ?? [], (nested) => {
      return endValue(source, current, nested, seen).andThen((ended) => {
        current = ended;
        return ok(undefined);
      });
    }).match(() => undefined, (error) => error);
    if (failed !== undefined) return err(failed);
  }

  return ok(withResult(current, unionLoans(loans)));
}

/** The flow after a value of each family ends, in order. The result of the flow stays what it was. */
export function endValues(source: string, flow: Flow, families: Iterable<string>): Result<Flow, InterpretTuffError> {
  let current = flow;
  return eachResult(families, (family) => {
    return endValue(source, current, family).andThen((ended) => {
      current = withResult(ended, current.result);
      return ok(undefined);
    });
  }).map(() => current);
}

/**
 * The flow after a value gets a second owner: a copy taken out of a reference or a loop element, which the first owner keeps.
 * Each owner would drop it, so it is an error when a drop of its family is declared.
 */
export function copyValues(source: string, flow: Flow, families: Iterable<string>): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const family of families) {
    if (hasDrop(current, family)) return err(secondOwner(source));

    current = withEvent(current, { kind: EventKind.Copies, family });
  }

  return ok(current);
}

/** The flow after a call does what the values that end or are copied in the body of its fn make happen. */
export function replayValues(source: string, flow: Flow, summary: Effects): Result<Flow, InterpretTuffError> {
  return endValues(source, flow, summary.drops ?? []).andThen((ended) => {
    const copied = copyValues(source, ended, summary.copies ?? []);
    return copied.andThen((copiedValue) => takeParts(source, copiedValue, summary.parts ?? []));
  });
}

export function receiverMoved(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MoveRejected,
    FILES.moves,
    echoInput(source),
    `${echoInput(name)} is moved out of its own drop`,
    "the value is ending, and what it holds is dropped after its drop, so a new owner would drop it a second time.",
    `read ${echoInput(name)} or a part of it in place, or take a reference to it, such as &${echoInput(name)}.`,
  );
}

function secondOwner(source: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MoveRejected,
    FILES.moves,
    echoInput(source),
    "a value with a drop is copied out of a reference or a loop element, which gives it a second owner",
    "the array or struct it is read from still holds the value, so the drop would run once for each owner.",
    "use the value in place, such as r[0].x, or take a reference to it, such as &held[0].",
  );
}

/**
 * The flow after a drop is declared, with what it does added to what the drops of its family do. A value may have been given any
 * of them, so the borrow check runs them all.
 */
export function declareDrop(flow: Flow, stmt: FnStatement, entry: Entry, captured: Loans): Flow {
  const family = familyOfDrop(stmt);
  const summary = entry.summary;
  if (family === undefined || summary === undefined) return flow;

  const joined = (earlier: Summary | undefined): Summary => ({ ...summary, accesses: [...(earlier?.accesses ?? []), ...summary.accesses] });
  const key = signatureKey(family);
  const declared = declareEntry(flow, key, { ...entry, id: flow.next, summary: joined(flow.scope.get(key)?.summary) }, captured);
  if (stmt.drops === undefined) return declared;

  return { ...declared, ownedDrops: new Map(declared.ownedDrops).set(family, joined(declared.ownedDrops?.get(family))) };
}

/**
 * The flow after a call of a fn whose body moves names declared outside it. A value with a drop can be taken once, so the
 * call moves the name as well. A value without one is copied, and stays.
 */
export function takeOuter(source: string, flow: Flow, takes: readonly Take[]): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const { id, surely } of takes) {
    // The take passes up to the body that makes the call, also before any drop is declared.
    current = withTake(current, id);
    const found = [...current.scope].find(([, entry]) => entry.id === id);
    if (found === undefined || !reachableFamilies(found[1].kind).some((family) => hasDrop(current, family))) continue;
    if (!usable(current, id)) return err(useAfterMove(source, found[0], "", false, "value"));

    const moved = withMoved(current, id, new Set([WHOLE]));
    current = surely ? moved : { ...moved, surely: current.surely };
  }

  return ok(current);
}

/** The first name declared outside a body that the body moves and whose value has a drop. */
export function takenWithDrop(flow: Flow, takes: readonly Take[]): string | undefined {
  const found = takes.map(({ id }) => [...flow.scope].find(([, entry]) => entry.id === id));
  return found.find((each) => each !== undefined && reachableFamilies(each[1].kind).some((family) => hasDrop(flow, family)))?.[0];
}

/** The families of the values that these takes reach, which a body that may run again gives a second owner. */
export function takenFamilies(flow: Flow, takes: readonly Take[]): readonly string[] {
  return takes.flatMap(({ id }) => reachableFamilies([...flow.scope.values()].find((entry) => entry.id === id)?.kind));
}

export function takesOutside(source: string, what: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MoveRejected,
    FILES.moves,
    echoInput(source),
    `${what} moves ${echoInput(name)}, which is declared outside it and has a drop`,
    "it may run any number of times, and each run would give the value another owner, which drops it again.",
    `read a part of ${echoInput(name)} instead, or pass the value in as an argument.`,
  );
}
