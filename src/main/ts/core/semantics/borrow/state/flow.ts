import { EventKind, type AccessEvent, type Borrower, type FlowEvent } from "./borrow-conflicts.ts";
import type { BreakStatement, ContinueStatement, NamespaceStatement, ReturnStatement, YieldStatement } from "../../../syntax/base/ast.ts";
import { FnMode } from "../../../syntax/nodes/ast-kinds.ts";
import { exportedMembers } from "../../state/export-members.ts";
import { mutOutKey, outKey } from "../../functions/functions.ts";
import type { TypeTable } from "../../state/query.ts";
import { SCOPE_MARK } from "../../calls/signature/signature.ts";
import { signatureKey, type FnSignature, type NameKind, type NameKinds } from "../../calls/signature/signature.ts";
import { isAggregate, isFnKind, isRefKind, isStructKind, movesOnRead, type Kind } from "../../types/base/kinds.ts";
export { isAggregate, movesOnRead } from "../../types/base/kinds.ts";
import { NO_LOANS, unionLoans, type Loans } from "./loans.ts";

/** One access that a function's body makes to a binding outside it. */
export interface OuterAccess {
  readonly name: string;
  readonly owner: number;
  readonly write: boolean;
  readonly moving: boolean;
  readonly exclusive: boolean;
}

/** The families of the values that a body ends, gives a second owner, or moves a part out of. */
export interface Effects {
  readonly drops?: readonly string[];
  readonly copies?: readonly string[];
  readonly parts?: readonly string[];
}

/** The name under which the effects of closure bodies are kept. No method has a space in its name. */
export const FN_VALUE = " fn";

/** The flow that also remembers what a body under this name does to values with drops. */
export function withEffects(flow: Flow, name: string, effects: Effects): Flow {
  const earlier = flow.effects?.get(name);
  const joined = (a: readonly string[] | undefined, b: readonly string[] | undefined): readonly string[] => [...new Set([...(a ?? []), ...(b ?? [])])];
  const next = { drops: joined(earlier?.drops, effects.drops), copies: joined(earlier?.copies, effects.copies), parts: joined(earlier?.parts, effects.parts) };

  return { ...flow, effects: new Map(flow.effects).set(name, next) };
}

/** A binding outside a body that the body moves, and whether it does so on every path. */
export interface Take {
  readonly id: number;
  readonly surely: boolean;
}

/** What a function's body does to the bindings outside it, which each call does again. */
export interface Summary extends Effects {
  readonly takes?: readonly Take[];
  /** The type parameters whose values the body leaves in a closure it returns. */
  readonly holds?: readonly string[];
  readonly accesses: readonly OuterAccess[];
  /** The outer bindings whose values the body uses. */
  readonly uses: readonly number[];
  /** What the body stores into each outer holder. */
  readonly stores: readonly (readonly [number, Loans])[];
  /** What the body stores through each parameter's references, in the order of the parameters. */
  readonly params: readonly Loans[];
}

/** A name in scope for the move check: the id of the binding it names, and the kind of its value. */
export interface Entry {
  readonly id: number;
  readonly kind: Kind | undefined;
  /** Set for an out let, whose name a bare this that ends a fn holds. */
  readonly out?: boolean;
  /** Set for an out let declared mut, whose exported field is mutable. */
  readonly mutable?: boolean;
  /** Set for a declared function, stored under its signature key. */
  readonly signature?: FnSignature;
  /**
   * Set for a name that is a view of a value that another place still owns, such as a loop element or a name that a pattern binds
   * over a value that stays put. Moving it is a copy, which a value with a drop does not have.
   */
  readonly view?: boolean;
  /** Set for the receiver of a drop, which the run drops after the drop: it can be read and never moved. */
  readonly ending?: boolean;
  /** Set for a declared function: what a call of it does to the names outside it. */
  readonly summary?: Summary;
}

/** A binding, or a temporary value, that may hold references: its name for messages, and what it borrows. */
export interface Holder {
  readonly name: string;
  readonly loans: Loans;
}

/**
 * The paths each binding has moved out of. "" is the whole array; "0" and "0.1"
 * are the elements that were moved out by index.
 */
export type Moved = ReadonlyMap<number, ReadonlySet<string>>;

/**
 * What the move check knows at one point: the names in scope, what each holder borrows,
 * which paths have moved, the next binding id, the events so far, and what the value of
 * the expression just walked borrows. Ids keep shadowed names apart.
 */
export interface Flow {
  readonly scope: ReadonlyMap<string, Entry>;
  readonly holders: ReadonlyMap<number, Holder>;
  readonly moved: Moved;
  readonly next: number;
  readonly events: readonly FlowEvent[];
  readonly result: Loans;
  /** The id of the first binding declared in the fn whose body is being walked; undefined at the top level. */
  readonly fnStart?: number;
  /** The kind of each expression, as the check found it. */
  readonly types?: TypeTable;
  /** The flows of the paths that yields left their blocks by, from each yield on: the block's end joins them, so what they did reaches it. */
  readonly exits?: readonly Flow[];
  /** Set on the flow of an exit: the statement that made it. A return leaves the fn body a break its loop, and a continue its run of one, not only the braced block. */
  readonly origin?: YieldStatement | ReturnStatement | BreakStatement | ContinueStatement;
  /** What the drops of owned types do, by family. It outlives the block of the type, since a value of it can too. */
  readonly ownedDrops?: ReadonlyMap<string, Summary>;
  /** What the bodies of methods and closures do to values with drops, by the name of the method, or FN_VALUE for closures. */
  readonly effects?: ReadonlyMap<string, Effects>;
  /** The bindings that are moved on every path here, so their drop does not run. */
  readonly surely?: ReadonlySet<number>;
  /** Set when a yield has run on every path here, so the statements after it are not on this path. */
  readonly unreachable?: boolean;
}

export const START: Flow = { scope: new Map(), holders: new Map(), moved: new Map(), next: 0, events: [], result: NO_LOANS };

/**
 * The flow after a namespace: what its declarations did stays, and only the entry of each out function stays in scope, under
 * its path. Each out function is stored under its signature key, so the entry is found by that key.
 */
export function exportEntries(stmt: NamespaceStatement, outer: Flow, inner: Flow): Flow {
  const scope = new Map(outer.scope);
  for (const member of exportedMembers(stmt)) {
    const key = member.isFn ? signatureKey(member.name) : member.name;
    const entry = inner.scope.get(key);
    if (entry !== undefined) scope.set(member.isFn ? signatureKey(member.path) : member.path, entry);
  }

  return { ...inner, scope };
}

/** The kinds of the names in scope. Inside a fn, the fn's own names follow the scope marker, as the check expects. */
export function kindsOf(flow: Flow): NameKinds {
  const named = (entries: [string, Entry][]): [string, NameKind][] => entries.flatMap(([name, entry]): [string, NameKind][] => {
    const pair: [string, NameKind] = [name, entry.signature ?? entry.kind];
    if (entry.out !== true) return [pair];

    const marks: [string, NameKind][] = [[outKey(name), undefined]];
    if (entry.mutable === true) marks.push([mutOutKey(name), undefined]);

    return [pair, ...marks];
  });
  if (flow.fnStart === undefined) return new Map(named([...flow.scope]));

  const start = flow.fnStart;
  const byId = [...flow.scope].sort(([, a], [, b]) => a.id - b.id);
  const outer = named(byId.filter(([, entry]) => entry.id < start));
  const inner = named(byId.filter(([, entry]) => entry.id >= start));
  const marked: [string, NameKind][] = [...outer, [SCOPE_MARK, undefined], ...inner];
  return new Map(marked);
}

export function usable(flow: Flow, id: number): boolean {
  return (flow.moved.get(id)?.size ?? 0) === 0;
}

export function withMoved(flow: Flow, id: number, paths: ReadonlySet<string>): Flow {
  const surely = new Set(flow.surely);
  // A move of the whole value, at a path known before running, takes it on this path.
  if (paths.has("") && !paths.has("*")) surely.add(id);
  else surely.delete(id);

  return { ...flow, moved: new Map(flow.moved).set(id, paths), surely };
}

export function withEvent(flow: Flow, event: FlowEvent): Flow {
  return { ...flow, events: [...flow.events, event] };
}

/** The flow that records a move of the binding with this id, when it is declared outside the body being walked. */
export function withTake(flow: Flow, id: number): Flow {
  return flow.fnStart === undefined || id >= flow.fnStart ? flow : withEvent(flow, { kind: EventKind.Takes, id });
}

/** The ids of the bindings declared before the mark that these events take. */
export function takenBefore(events: readonly FlowEvent[], mark: number): readonly Take[] {
  const ids = events.flatMap((event) => (event.kind === EventKind.Takes && event.id < mark ? [event.id] : []));
  return [...new Set(ids)].map((id) => ({ id, surely: false }));
}

export function withResult(flow: Flow, result: Loans): Flow {
  return { ...flow, result };
}

export function loansOf(flow: Flow, id: number): Loans {
  return flow.holders.get(id)?.loans ?? NO_LOANS;
}

/** The flow after the holder with this id takes a new value, which borrows these loans. */
export function withHolder(flow: Flow, id: number, name: string, loans: Loans): Flow {
  return { ...flow, holders: new Map(flow.holders).set(id, { name, loans }) };
}

/** The flow after a new name is bound to a value that borrows these loans. */
/** The flow with the entry of name marked as an out let, mutable when the let is mut. */
export function withOutEntry(flow: Flow, name: string, mutable: boolean): Flow {
  const entry = flow.scope.get(name);
  if (entry === undefined) return flow;

  return { ...flow, scope: new Map(flow.scope).set(name, { ...entry, out: true, mutable }) };
}

/** The flow with each of these names marked as a view of a value that another place owns. */
export function asViews(flow: Flow, names: readonly string[]): Flow {
  const scope = new Map(flow.scope);
  for (const name of names) {
    const entry = scope.get(name);
    if (entry !== undefined) scope.set(name, { ...entry, view: true });
  }

  return { ...flow, scope };
}

export function declare(flow: Flow, name: string, kind: Kind | undefined, loans: Loans): Flow {
  return declareEntry(flow, name, { id: flow.next, kind }, loans);
}

/** The flow after a new entry, whose id is the next one, is bound under the name. */
export function declareEntry(flow: Flow, name: string, entry: Entry, loans: Loans): Flow {
  const { id } = entry;
  const scope = new Map(flow.scope).set(name, entry);

  return { ...withHolder(flow, id, name, loans), scope, next: id + 1 };
}

/**
 * The flow after a value that borrows these loans is stored into part of the binding with
 * this id, or through it: the binding, and everything it borrows with &mut, may now hold them.
 */
export function stored(flow: Flow, id: number, loans: Loans): Flow {
  if (loans.size === 0) return flow;

  const owners = [...loansOf(flow, id)].filter(([, writable]) => writable).map(([owner]) => owner);
  return storedIn(flow, [id, ...owners], loans);
}

/**
 * The flow after each of these holders may also hold the loans. A holder that borrows one of
 * them may reach the loans through it, so it may hold them too, and so on.
 */
export function storedIn(flow: Flow, ids: readonly number[], loans: Loans): Flow {
  const holders = new Map(flow.holders);
  const waiting = [...ids];
  const add = (id: number): boolean => {
    const holder = holders.get(id);
    if (holder === undefined) return false;

    const joined = unionLoans([holder.loans, loans]);
    if (sameLoans(joined, holder.loans)) return false;

    holders.set(id, { name: holder.name, loans: joined });
    return true;
  };
  for (const id of ids) add(id);

  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    for (const [other, holder] of holders) {
      if (holder.loans.has(id) && add(other)) waiting.push(other);
    }
  }

  return { ...flow, holders };
}

/** The flow after the holder with this id takes a new value: whoever borrows it may reach what the value borrows. */
export function rebound(flow: Flow, id: number, name: string, loans: Loans): Flow {
  const replaced = withHolder(flow, id, name, loans);

  return storedIn(replaced, [...borrowersOf(replaced, id)].map((borrower) => borrower.id), loans);
}

/** The holders that borrow the binding with this id now. */
function borrowersOf(flow: Flow, id: number): readonly Borrower[] {
  return [...flow.holders].flatMap(([holder, { name, loans }]): readonly Borrower[] => {
    const writable = loans.get(id);
    return writable === undefined ? [] : [{ id: holder, name, writable }];
  });
}

/** An access to the binding with this id, recorded with the borrows that are visible at it. */
export function accessAt(flow: Flow, name: string, id: number, write: boolean, moving: boolean, exclusive = false): AccessEvent {
  return { kind: EventKind.Access, name, owner: id, write, moving, exclusive, borrowers: borrowersOf(flow, id) };
}

export function sameLoans(a: Loans, b: Loans): boolean {
  return a.size === b.size && [...a].every(([owner, writable]) => b.get(owner) === writable);
}

/** Whether the bindings declared before the mark borrow the same and have the same parts moved in both flows. */
export function settled(a: Flow, b: Flow, mark: number): boolean {
  const outer = [...new Set([...a.holders.keys(), ...b.holders.keys()])].filter((id) => id < mark);
  const moved = [...new Set([...a.moved.keys(), ...b.moved.keys()])].filter((id) => id < mark);

  return (
    outer.every((id) => sameLoans(loansOf(a, id), loansOf(b, id))) &&
    moved.every((id) => [...(a.moved.get(id) ?? [])].sort().join() === [...(b.moved.get(id) ?? [])].sort().join())
  );
}

/** A holder that borrows an owner declared after the mark, which is gone once the scope that began at the mark ends. */
export interface Escape {
  readonly holder: string;
  readonly owner: string;
}

/** The first reference that would outlive the scope that began at the mark: in the value, or in an outer holder. */
export function escapeFrom(flow: Flow, mark: number): Escape | undefined {
  const outer = [...flow.holders].filter(([id]) => id < mark).map(([, holder]) => holder);
  for (const holder of [{ name: "the value of a block", loans: flow.result }, ...outer]) {
    const owner = [...holder.loans.keys()].find((id) => id >= mark);
    if (owner !== undefined) return { holder: holder.name, owner: flow.holders.get(owner)?.name ?? "a local" };
  }

  return undefined;
}

/** The flow after a block or branch ends: its names go out of scope, but what it did stays. */
export function leave(outer: Flow, inner: Flow): Flow {
  return { ...inner, scope: outer.scope };
}

/**
 * The flow after two alternative paths join. base is the flow where they split,
 * and b's events after base follow a's. A path moved on either side is possibly moved,
 * and a holder may borrow what it borrows on either side.
 */
/**
 * The exits of two flows, one for each statement that left. b is the later flow: a loop walks its body again from a flow that
 * holds all the earlier walk did, so the later exit of a statement replaces the earlier one.
 */
export function unionExits(a: Flow, b: Flow): readonly Flow[] {
  return [...new Map([...(a.exits ?? []), ...(b.exits ?? [])].map((exit) => [exit.origin, exit])).values()];
}

export function merge(base: Flow, a: Flow, b: Flow): Flow {
  const ids = new Set([...a.moved.keys(), ...b.moved.keys()]);
  const moved = new Map(
    [...ids].map((id): [number, ReadonlySet<string>] => [
      id,
      new Set([...(a.moved.get(id) ?? []), ...(b.moved.get(id) ?? [])]),
    ]),
  );
  const holders = new Map(a.holders);
  for (const [id, holder] of b.holders) {
    const other = holders.get(id);
    // A holder that neither path changed stays the same object, so a change can be told apart.
    if (other !== holder) holders.set(id, { name: holder.name, loans: unionLoans([holder.loans, other?.loans ?? NO_LOANS]) });
  }

  return {
    scope: a.scope,
    holders,
    moved,
    next: Math.max(a.next, b.next),
    events: [...a.events, ...b.events.slice(base.events.length)],
    result: unionLoans([a.result, b.result]),
    exits: unionExits(a, b),
    fnStart: a.fnStart,
    types: a.types,
    ownedDrops: new Map([...(a.ownedDrops ?? []), ...(b.ownedDrops ?? [])]),
    effects: [...(b.effects ?? [])].reduce((joined, [name, effects]) => withEffects({ ...joined }, name, effects), a).effects,
    surely: new Set([...(a.surely ?? [])].filter((id) => b.surely?.has(id) === true)),
    // A join is of paths that go on, so it is no exit, and it is reachable.
    origin: undefined,
    unreachable: undefined,
  } satisfies Record<keyof Flow, unknown>;
}
