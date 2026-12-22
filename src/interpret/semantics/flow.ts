import type { FlowEvent } from "./borrow-conflicts.ts";
import type { FnSignature, NameKind, NameKinds } from "./functions.ts";
import { isScalarKind, type Kind } from "./types/operate.ts";
import type { Expr } from "../syntax/ast.ts";

/**
 * A name in scope for the move check: the id of the binding it names, the kind
 * of its value, and, for a reference, the id of the array it borrows and
 * whether the borrow is &mut.
 */
export interface Entry {
  readonly id: number;
  readonly kind: Kind | undefined;
  readonly borrows: number | undefined;
  readonly writable: boolean;
  /** Set for a declared function, stored under its signature key. */
  readonly signature?: FnSignature;
}

/**
 * The paths each binding has moved out of. "" is the whole array; "0" and "0.1"
 * are the elements that were moved out by index.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the moved sets are copied when they change, never mutated in place
export type Moved = ReadonlyMap<number, ReadonlySet<string>>;

/**
 * What the move check knows at one point: the names in scope, which paths have
 * moved, the next binding id, and the events so far. Ids keep shadowed names apart.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the flow is copied at each step, never mutated in place
export interface Flow {
  readonly scope: ReadonlyMap<string, Entry>;
  readonly moved: Moved;
  readonly next: number;
  readonly events: readonly FlowEvent[];
}

/** An index chain such as a[i][j]: the expression it starts from, and the indexes from the outside in. */
// eslint-disable-next-line functional/type-declaration-immutability -- the index list is built once from the tree and never mutated
export interface IndexChain {
  readonly root: Expr;
  readonly indexes: readonly Expr[];
}

export const START: Flow = { scope: new Map(), moved: new Map(), next: 0, events: [] };

export function isArray(kind: Kind | undefined): boolean {
  return kind !== undefined && !isScalarKind(kind);
}

export function kindsOf(flow: Flow): NameKinds {
  return new Map([...flow.scope].map(([name, entry]): [string, NameKind] => [name, entry.signature ?? entry.kind]));
}

export function usable(flow: Flow, id: number): boolean {
  return (flow.moved.get(id)?.size ?? 0) === 0;
}

export function withMoved(flow: Flow, id: number, paths: ReadonlySet<string>): Flow {
  return { ...flow, moved: new Map(flow.moved).set(id, paths) };
}

export function withEvent(flow: Flow, event: FlowEvent): Flow {
  return { ...flow, events: [...flow.events, event] };
}

/** The flow after a block or branch ends: its names go out of scope, but what it did stays. */
export function leave(outer: Flow, inner: Flow): Flow {
  return { scope: outer.scope, moved: inner.moved, next: inner.next, events: inner.events };
}

/**
 * The flow after two alternative paths join. base is the flow where they split,
 * and b's events after base follow a's. A path moved on either side is possibly moved.
 */
export function merge(base: Flow, a: Flow, b: Flow): Flow {
  const ids = new Set([...a.moved.keys(), ...b.moved.keys()]);
  const moved = new Map(
    [...ids].map((id): [number, ReadonlySet<string>] => [
      id,
      new Set([...(a.moved.get(id) ?? []), ...(b.moved.get(id) ?? [])]),
    ]),
  );
  return {
    scope: a.scope,
    moved,
    next: Math.max(a.next, b.next),
    events: [...a.events, ...b.events.slice(base.events.length)],
  };
}
