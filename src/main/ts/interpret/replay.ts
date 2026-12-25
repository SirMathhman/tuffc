// Records the calls of extern fns that the interpreter makes, and gives the compiled run hosts that replay them, so that a host
// function runs once although the program runs twice.
import type { HostFns } from "../core/semantics/state/scope.ts";
import { handles } from "../core/semantics/calls/host/convert.ts";

type HostFn = HostFns[string];

/** One call of a host function: the JSON of its arguments, and what it returned. */
interface Call {
  readonly args: string;
  /** What the call returned: the value itself until it is copied, which the next call or the replay does. */
  returned: unknown;
}

/** The hosts of the two runs. */
export interface Recording {
  /** The host functions, each recording its calls. */
  readonly recorded: HostFns;
  /** Stand-ins that give each call what the recorded one gave. */
  readonly replayed: HostFns;
  /** Whether the replayed run has made the calls that were recorded: the same ones, with the same arguments, and no fewer. */
  matched(): boolean;
  /** Whether a recorded call has not returned, so what is thrown is the host's own. */
  threw(): boolean;
}

const identities = new WeakMap<object, number>();
let identified = 0;

/** What stands for a value that is compared by which one it is, such as a handle of an extern type. */
function identity(value: object): string {
  const known = identities.get(value) ?? ++identified;
  identities.set(value, known);
  return `#${known}`;
}

/**
 * The JSON of arguments, the same for objects with the same fields in any order. A bigint is written as its digits and n, and a
 * handle of an extern type, a function, or an object of a class, which may hold anything, is written as which one it is.
 */
function written(args: readonly unknown[]): string {
  return JSON.stringify(args, (_, value: unknown) => {
    if (typeof value === "bigint") return `${value}n`;
    if (typeof value === "function") return identity(value);
    if (typeof value !== "object" || value === null) return value;
    if (handles.has(value)) return identity(value);
    if (Array.isArray(value)) return value;
    if (Object.getPrototypeOf(value) !== Object.prototype) return identity(value);

    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1)));
  });
}

/** Hosts whose properties are read as those of given are, so that reading one fails where reading the given one does. */
function wrapped(given: HostFns, wrap: (name: string, host: HostFn) => HostFn): HostFns {
  const hosts: Record<string, HostFn> = {};
  for (const name of Object.getOwnPropertyNames(given)) {
    Object.defineProperty(hosts, name, {
      enumerable: true,
      get: (): unknown => {
        const host = given[name];
        return typeof host === "function" ? wrap(name, host) : host;
      },
    });
  }

  return hosts;
}

/**
 * A copy of the arrays and plain objects of a value. A handle of an extern type, or any other object, is kept as it is, since a copy would lose the fields it
 * has from its prototype.
 */
function snapshot(value: unknown): unknown {
  if (typeof value === "object" && value !== null && handles.has(value)) return value;
  if (Array.isArray(value)) return value.map(snapshot);
  if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value;

  return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, snapshot(part)]));
}

export function recording(given: HostFns): Recording {
  const logs = new Map<string, Call[]>();
  const taken = new Map<string, number>();
  const order: string[] = [];
  const made: string[] = [];
  let diverged = false;
  let running = false;
  const logOf = (name: string): Call[] => {
    const found = logs.get(name) ?? [];
    logs.set(name, found);
    return found;
  };
  // A result is copied after the interpreter has read it, which says which of its parts are handles, and before the host runs
  // again and may change it.
  let uncopied: Call | undefined;
  const copy = (): void => {
    if (uncopied !== undefined) uncopied.returned = snapshot(uncopied.returned);

    uncopied = undefined;
  };
  const recorded = wrapped(given, (name, host) => (...args) => {
    order.push(name);
    const taking = written(args);
    copy();
    running = true;
    const returned = host(...args);
    running = false;
    // A host may change what it returned later, so the compiled run is given what it returned at this call.
    uncopied = { args: taking, returned };
    logOf(name).push(uncopied);
    return returned;
  });
  const replayed = wrapped(given, (name) => (...args) => {
    const index = taken.get(name) ?? 0;
    taken.set(name, index + 1);
    made.push(name);
    copy();
    const call = logOf(name)[index];
    diverged ||= call === undefined || call.args !== written(args);
    return call?.returned;
  });

  return { recorded, replayed, matched: () => !diverged && made.join() === order.join(), threw: () => running };
}
